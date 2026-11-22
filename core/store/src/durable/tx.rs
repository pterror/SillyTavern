//! One operation on the keyspace: a read on a view, or a write on the stage its record derives on, which holds what
//! it wrote over what it read from; its entries go to the log as one commit only when every part of it succeeded.

use std::cell::RefCell;
use std::collections::{BTreeSet, HashMap};
use std::hash::{BuildHasherDefault, Hasher};
use std::rc::Rc;

use super::codec::{Dec, Enc, Fill, W, prefix_end};
use super::disk::{Keys, Staging};
use super::graph::GNode;
use super::keys;
use super::state::{Meta, Registry};
use crate::interface::*;

/// Hashes the store's own ids and names for its maps in memory, which no outside input chooses the keys of.
#[derive(Default)]
pub struct IdHasher(u64);

impl Hasher for IdHasher {
    fn finish(&self) -> u64 {
        self.0
    }

    fn write(&mut self, bytes: &[u8]) {
        let mut chunks = bytes.chunks_exact(8);
        for c in &mut chunks {
            self.write_u64(u64::from_le_bytes(c.try_into().unwrap()));
        }
        let rest = chunks.remainder();
        if !rest.is_empty() {
            let mut b = [0u8; 8];
            b[..rest.len()].copy_from_slice(rest);
            self.write_u64(u64::from_le_bytes(b));
        }
    }

    fn write_u64(&mut self, n: u64) {
        self.0 = (self.0.rotate_left(5) ^ n).wrapping_mul(0x517c_c1b7_2722_0a95);
    }

    fn write_u8(&mut self, n: u8) {
        self.write_u64(u64::from(n));
    }

    fn write_usize(&mut self, n: usize) {
        self.write_u64(n as u64);
    }
}

pub type IdMap<K, V> = HashMap<K, V, BuildHasherDefault<IdHasher>>;

/// Graph nodes and declarations as last committed, and values' nodes as read, each cache cleared whole when it
/// outgrows its bound.
#[derive(Default)]
pub struct Caches {
    pub graph: IdMap<NodeId, Rc<GNode>>,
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

/// A component's value at a node, of an entity, as of a view's `upto` and `at`.
pub type ValueAt = (NodeId, EntityId, Name, u64, u64);

pub fn storage(e: String) -> Error {
    Error::Storage(e)
}

pub struct Tx<'a, K: Keys> {
    base: &'a mut K,
    wrote: bool,
    /// Whether it wrote graph nodes or declarations, which the shared caches then may not hold as it reads them.
    wrote_graph: bool,
    wrote_decls: bool,
    /// Tags of its record this write wrote lately, so it writes each once while it remembers them.
    tags: BTreeSet<Vec<u8>>,
    /// Whether it tagged its record, which then keeps its length for the release of it.
    tagged: bool,
    /// The position of the record this write is.
    pub record_pos: u64,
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
    pub sums: RefCell<IdMap<EntityId, Rc<super::cells::Sum>>>,
    /// The keys of list links this position set, with the position: the first set at a position keeps what the
    /// link was before it.
    set_now: (u64, std::collections::HashSet<Vec<u8>>),
    /// Values composed since this operation last wrote.
    pub values: RefCell<IdMap<ValueAt, crate::rules::Merged>>,
    /// While a record's frame is being written: the value nodes its stretch of the write touched, and whether each
    /// was stored before.
    pub touched: Option<HashMap<st_core_value::tree::Id, bool>>,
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
            wrote: false,
            wrote_graph: false,
            wrote_decls: false,
            tags: BTreeSet::new(),
            tagged: false,
            record_pos: 0,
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
            set_now: (0, std::collections::HashSet::new()),
            sums: RefCell::new(IdMap::default()),
            values: RefCell::new(IdMap::default()),
            touched: None,
        }
    }

    pub fn cache(&self) -> &RefCell<Caches> {
        self.cache
    }

    pub fn base(&self) -> &K {
        self.base
    }

    pub fn base_mut(&mut self) -> &mut K {
        self.base
    }

    pub fn call(&self, f: &Func, args: &[Value]) -> Result<Value> {
        self.run.run(f, args).map_err(Error::Failed)
    }

    /// Calls `f` with the bytes `key` holds, in place. `f` must not read the keyspace.
    pub fn get_with<T>(&self, key: &[u8], f: impl FnOnce(Option<&[u8]>) -> T) -> Result<T> {
        self.base.get(key, f).map_err(storage)
    }

    pub fn get(&self, key: &[u8]) -> Result<Option<Vec<u8>>> {
        self.get_with(key, |b| b.map(<[u8]>::to_vec))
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
        match key.first() {
            Some(&keys::GNODE) => self.wrote_graph = true,
            Some(&keys::DECL) => self.wrote_decls = true,
            _ => {}
        }
        let values = self.values.get_mut();
        if !values.is_empty() {
            values.clear();
        }
    }

    /// Up to `limit` entries of `[start, end)`, from the end when `rev`.
    pub fn scan(&self, start: &[u8], end: &[u8], limit: usize, rev: bool) -> Result<Vec<(Vec<u8>, Vec<u8>)>> {
        let mut out = Vec::new();
        if limit > 0 {
            self.visit(start, end, rev, |k, v| {
                out.push((k.to_vec(), v.to_vec()));
                out.len() < limit
            })?;
        }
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

    pub fn cached_node(&self, n: NodeId, decode: impl Fn(&[u8]) -> Dec<GNode>) -> Result<Option<Rc<GNode>>> {
        let read = |tx: &Self| -> Result<Option<GNode>> {
            tx.get_with(&keys::gnode(n), |b| b.map(&decode).transpose())?
        };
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

    /// Whether this is the first time the current position sets `key`.
    pub fn first_set_now(&mut self, key: &[u8]) -> bool {
        if self.set_now.0 != self.meta.last {
            self.set_now = (self.meta.last, std::collections::HashSet::new());
        }
        self.set_now.1.insert(key.to_vec())
    }

    pub fn take_pos(&mut self) -> u64 {
        self.meta.last += 1;
        self.meta.last
    }

    /// The tag naming this write's record under `tag`.
    fn tag_key(&self, tag: &[u8]) -> Vec<u8> {
        let mut k = tag.to_vec();
        k.extend_from_slice(&self.record_pos.to_be_bytes());
        k
    }
}

impl<K: Staging> Tx<'_, K> {
    pub fn tag_entity(&mut self, e: EntityId) {
        self.tag(&keys::recent(e));
    }

    /// Tags this write's record under `tag`: a release of what the tag names releases the record.
    pub fn tag(&mut self, tag: &[u8]) {
        let k = self.tag_key(tag);
        if self.tags.contains(&k) {
            return;
        }
        if self.tags.len() >= MEMO {
            self.tags.clear();
        }
        self.base.put(&k, &[]);
        self.tags.insert(k);
        self.tagged = true;
    }

    /// Takes the tag of this write's record under `tag` away.
    pub fn untag(&mut self, tag: &[u8]) {
        let k = self.tag_key(tag);
        self.base.del(&k);
        self.tags.remove(&k);
    }

    /// Whether `k`, a tag, names this write's record.
    pub fn tags_this(&self, k: &[u8]) -> bool {
        k.ends_with(&self.record_pos.to_be_bytes())
    }
}

impl<K: Staging> Tx<'_, K> {
    pub fn put(&mut self, key: Vec<u8>, value: &[u8]) {
        self.base.put(&key, value);
        self.wrote_key(&key);
    }

    /// Puts `value`, encoded where the stage keeps it.
    pub fn put_enc(&mut self, key: Vec<u8>, value: &impl Enc) {
        let len = value.len();
        self.base.put_with(&key, len, |b| {
            let mut w = W(Fill(b, 0));
            value.enc(&mut w);
            debug_assert_eq!(w.0.1, len, "an encoding writes what it counted");
        });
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

    /// Ends the write of the record at `pos`, `len` bytes long: the length, when it was tagged, and the records it
    /// released go to its stage.
    pub fn settle(mut self, pos: u64, len: u64) {
        if self.tagged {
            self.put(keys::reclen(pos), &len.to_be_bytes());
        }
        for (p, l) in std::mem::take(&mut self.releases) {
            self.base.put(&keys::released(p), &[]);
            self.base.release(p, l);
        }
    }
}
