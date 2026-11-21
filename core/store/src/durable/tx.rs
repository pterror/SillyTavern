//! One operation on the keyspace: a read on a view, or a write on the stage its record derives on, which holds what
//! it wrote over what it read from; its entries go to the log as one commit only when every part of it succeeded.

use std::cell::RefCell;
use std::collections::{BTreeSet, HashMap};
use std::rc::Rc;

use super::codec::{Dec, prefix_end};
use super::disk::{Keys, Staging};
use super::graph::GNode;
use super::keys;
use super::state::{Meta, Registry};
use crate::interface::*;

/// Graph nodes and declarations as last committed, and values' nodes as read, each cache cleared whole when it
/// outgrows its bound.
#[derive(Default)]
pub struct Caches {
    pub graph: HashMap<NodeId, Rc<GNode>>,
    pub decls: HashMap<Name, Rc<Vec<(u64, Decl)>>>,
    /// Values of nodes by id; a node's value is the same wherever and whenever it is read.
    pub nodes: HashMap<st_core_value::tree::Id, Value>,
    /// The ids of the values `nodes` holds, by where their subtrees are.
    pub ids: HashMap<usize, st_core_value::tree::Id>,
}

const NODE_CACHE: usize = 1 << 16;

impl Caches {
    pub fn hold_node(&mut self, id: st_core_value::tree::Id, v: &Value) {
        if self.nodes.len() >= NODE_CACHE {
            self.nodes.clear();
            self.ids.clear();
        }
        if let Some(p) = super::content::ptr_of(v) {
            self.ids.insert(p, id);
        }
        self.nodes.insert(id, v.clone());
    }
}

const GRAPH_CACHE: usize = 1 << 16;
const DECL_CACHE: usize = 1 << 10;
/// The entities' summaries and composed values one operation remembers; past it, it forgets them all.
pub const MEMO: usize = 1 << 12;

/// Reads one operation remembers; past this many bytes of them, it forgets them all.
const READ_CACHE: usize = 8 << 20;
/// The ranges it remembers at most.
const SCANS: usize = 256;

type Entries = Vec<(Vec<u8>, Vec<u8>)>;
/// A range read: from where, to where, its limit, whether from the end, and what it held.
type Scan = (Vec<u8>, Vec<u8>, usize, bool, Entries);

/// What an operation read, kept so it reads each once; a write forgets what it may have changed.
#[derive(Default)]
struct Read {
    gets: HashMap<Vec<u8>, Option<Vec<u8>>>,
    scans: Vec<Scan>,
    bytes: usize,
}

impl Read {
    fn room(&mut self, n: usize) {
        self.bytes += n;
        if self.bytes > READ_CACHE || self.scans.len() >= SCANS {
            self.gets.clear();
            self.scans.clear();
            self.bytes = n;
        }
    }

    /// Forgets what a write of `key` may have changed.
    fn wrote(&mut self, key: &[u8]) {
        self.gets.remove(key);
        self.scans
            .retain(|(s, e, ..)| !(s.as_slice() <= key && key < e.as_slice()));
    }
}

/// A component's value at a node, of an entity, as of a view's `upto` and `at`.
pub type ValueAt = (NodeId, EntityId, Name, u64, u64);

pub fn storage(e: String) -> Error {
    Error::Storage(e)
}

pub struct Tx<'a, K: Keys> {
    base: &'a mut K,
    read: RefCell<Read>,
    wrote: bool,
    /// Whether it wrote graph nodes or declarations, which the shared caches then may not hold as it reads them.
    wrote_graph: bool,
    wrote_decls: bool,
    /// Tags of the records this commit writes: see [`super::disk::records`].
    pub tags: BTreeSet<Vec<u8>>,
    pub releases: BTreeSet<(u64, u64)>,
    pub meta: Meta,
    pub reg: Rc<Registry>,
    pub run: &'a dyn Run,
    pub config: Config,
    cache: &'a RefCell<Caches>,
    /// Indexes whose registry entry this operation changed.
    pub reg_dirty: BTreeSet<u64>,
    /// Blobs and holds a step left unnamed, to collect.
    pub unkept: Vec<Kept>,
    /// Whether this operation took nodes out of the graph, or declared.
    pub cleared_graph: bool,
    pub declared: bool,
    /// The live watches, and the events this operation's steps gave them.
    pub live: Vec<(WatchId, super::watch::Watch)>,
    pub emitted: Vec<(WatchId, Event)>,
    pub sums: RefCell<HashMap<EntityId, Rc<super::cells::Sum>>>,
    /// Values composed since this operation last wrote.
    pub values: RefCell<HashMap<ValueAt, crate::rules::Merged>>,
}

impl<'a, K: Keys> Tx<'a, K> {
    pub fn new(
        base: &'a mut K,
        meta: Meta,
        reg: Rc<Registry>,
        run: &'a dyn Run,
        config: Config,
        cache: &'a RefCell<Caches>,
    ) -> Tx<'a, K> {
        Tx {
            base,
            read: RefCell::new(Read::default()),
            wrote: false,
            wrote_graph: false,
            wrote_decls: false,
            tags: BTreeSet::new(),
            releases: BTreeSet::new(),
            meta,
            reg,
            run,
            config,
            cache,
            reg_dirty: BTreeSet::new(),
            unkept: Vec::new(),
            cleared_graph: false,
            declared: false,
            live: Vec::new(),
            emitted: Vec::new(),
            sums: RefCell::new(HashMap::new()),
            values: RefCell::new(HashMap::new()),
        }
    }

    pub fn cache(&self) -> &RefCell<Caches> {
        self.cache
    }

    pub fn base(&self) -> &K {
        self.base
    }

    pub fn call(&self, f: &Func, args: &[Value]) -> Result<Value> {
        self.run.run(f, args).map_err(Error::Failed)
    }

    /// Calls `f` with the bytes `key` holds, in place. `f` must not read the keyspace.
    pub fn get_with<T>(&self, key: &[u8], f: impl FnOnce(Option<&[u8]>) -> T) -> Result<T> {
        if let Some(v) = self.read.borrow().gets.get(key) {
            return Ok(f(v.as_deref()));
        }
        self.base.get(key, f).map_err(storage)
    }

    pub fn get(&self, key: &[u8]) -> Result<Option<Vec<u8>>> {
        if let Some(v) = self.read.borrow().gets.get(key) {
            return Ok(v.clone());
        }
        let v = self.base.get(key, |b| b.map(<[u8]>::to_vec)).map_err(storage)?;
        let mut r = self.read.borrow_mut();
        r.room(key.len() + v.as_ref().map_or(0, Vec::len));
        r.gets.insert(key.to_vec(), v.clone());
        Ok(v)
    }

    pub fn has(&self, key: &[u8]) -> Result<bool> {
        self.get_with(key, |b| b.is_some())
    }

    /// Calls `f` with each entry of `[start, end)` in key order (from the end when `rev`), in place, until it
    /// returns false. `f` must not read the keyspace.
    pub fn visit(&self, start: &[u8], end: &[u8], rev: bool, f: impl FnMut(&[u8], &[u8]) -> bool) -> Result<()> {
        self.base.visit(start, end, rev, f).map_err(storage)
    }

    pub fn wrote(&self) -> bool {
        self.wrote
    }

    fn wrote_key(&mut self, key: &[u8]) {
        self.wrote = true;
        self.read.get_mut().wrote(key);
        match key.first() {
            Some(&keys::GNODE) => self.wrote_graph = true,
            Some(&keys::DECL) => self.wrote_decls = true,
            _ => {}
        }
        self.values.get_mut().clear();
    }

    /// Up to `limit` entries of `[start, end)`, from the end when `rev`.
    pub fn scan(&self, start: &[u8], end: &[u8], limit: usize, rev: bool) -> Result<Vec<(Vec<u8>, Vec<u8>)>> {
        if let Some(hit) = self
            .read
            .borrow()
            .scans
            .iter()
            .find(|(s, e, l, r, _)| s.as_slice() == start && e.as_slice() == end && *l == limit && *r == rev)
        {
            return Ok(hit.4.clone());
        }
        let mut out = Vec::new();
        if limit > 0 {
            self.visit(start, end, rev, |k, v| {
                out.push((k.to_vec(), v.to_vec()));
                out.len() < limit
            })?;
        }
        let mut r = self.read.borrow_mut();
        r.room(out.iter().map(|(a, b)| a.len() + b.len()).sum::<usize>() + start.len() + end.len());
        r.scans.push((start.to_vec(), end.to_vec(), limit, rev, out.clone()));
        Ok(out)
    }

    pub fn scan_prefix(&self, prefix: &[u8], limit: usize, rev: bool) -> Result<Vec<(Vec<u8>, Vec<u8>)>> {
        self.scan(prefix, &prefix_end(prefix), limit, rev)
    }

    /// Every entry under `prefix`. For tables bounded by what one entity, node or cell holds.
    pub fn all(&self, prefix: &[u8]) -> Result<Vec<(Vec<u8>, Vec<u8>)>> {
        self.scan_prefix(prefix, usize::MAX, false)
    }

    /// The keys under `prefix`.
    pub fn keys_under(&self, prefix: &[u8]) -> Result<Vec<Vec<u8>>> {
        let mut out = Vec::new();
        self.visit(prefix, &prefix_end(prefix), false, |k, _| {
            out.push(k.to_vec());
            true
        })?;
        Ok(out)
    }

    /// The last entry of `[start, end)`.
    pub fn last_in(&self, start: &[u8], end: &[u8]) -> Result<Option<(Vec<u8>, Vec<u8>)>> {
        Ok(self.scan(start, end, 1, true)?.pop())
    }

    pub fn first_in(&self, start: &[u8], end: &[u8]) -> Result<Option<(Vec<u8>, Vec<u8>)>> {
        Ok(self.scan(start, end, 1, false)?.pop())
    }

    pub fn cached_node(
        &self,
        n: NodeId,
        key: &[u8],
        decode: impl Fn(&[u8]) -> Dec<GNode>,
    ) -> Result<Option<Rc<GNode>>> {
        let read = |tx: &Self| -> Result<Option<GNode>> { tx.get_with(key, |b| b.map(&decode).transpose())? };
        if self.wrote_graph {
            return Ok(read(self)?.map(Rc::new));
        }
        if let Some(g) = self.cache.borrow().graph.get(&n) {
            return Ok(Some(g.clone()));
        }
        let Some(g) = read(self)? else {
            return Ok(None);
        };
        let g = Rc::new(g);
        let mut c = self.cache.borrow_mut();
        if c.graph.len() >= GRAPH_CACHE {
            c.graph.clear();
        }
        c.graph.insert(n, g.clone());
        Ok(Some(g))
    }

    /// The component's declarations, each from the position it was made at.
    pub fn decls(&self, c: &str) -> Result<Rc<Vec<(u64, Decl)>>> {
        if !self.wrote_decls
            && let Some(d) = self.cache.borrow().decls.get(c)
        {
            return Ok(d.clone());
        }
        let mut out = Vec::new();
        for (k, v) in self.all(&keys::decls(c))? {
            let pos = super::codec::u64_of(&k[k.len() - 8..])?;
            out.push((pos, super::state::decode_decl(&v)?));
        }
        let out = Rc::new(out);
        if !self.wrote_decls {
            let mut cache = self.cache.borrow_mut();
            if cache.decls.len() >= DECL_CACHE {
                cache.decls.clear();
            }
            cache.decls.insert(c.into(), out.clone());
        }
        Ok(out)
    }

    pub fn registry(&mut self) -> &mut Registry {
        Rc::make_mut(&mut self.reg)
    }

    pub fn take_pos(&mut self) -> u64 {
        self.meta.last += 1;
        self.meta.last
    }

    pub fn tag_entity(&mut self, e: EntityId) {
        self.tags.insert(keys::recent(e));
    }
}

impl<K: Staging> Tx<'_, K> {
    pub fn put(&mut self, key: Vec<u8>, value: Vec<u8>) {
        self.base.put(&key, &value);
        self.wrote_key(&key);
    }

    pub fn del(&mut self, key: Vec<u8>) {
        self.base.del(&key);
        self.wrote_key(&key);
    }

    /// Deletes every entry under `prefix`.
    pub fn del_prefix(&mut self, prefix: &[u8]) -> Result<()> {
        for k in self.keys_under(prefix)? {
            self.del(k);
        }
        Ok(())
    }

    /// Ends the write of the record at `pos`, `len` bytes long: its tags and the records it released go to its
    /// stage.
    pub fn settle(mut self, pos: u64, len: u64) {
        for t in std::mem::take(&mut self.tags) {
            let mut k = t;
            k.extend_from_slice(&pos.to_be_bytes());
            self.put(k, len.to_be_bytes().to_vec());
        }
        for (p, l) in std::mem::take(&mut self.releases) {
            self.base.put(&keys::released(p), &[]);
            self.base.release(p, l);
        }
    }
}
