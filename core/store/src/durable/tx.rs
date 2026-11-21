//! One operation's view of the keyspace: what it wrote, over the snapshot it started from. A write runs in one,
//! and its entries go to the log as one commit only when every part of it succeeded.

use std::cell::RefCell;
use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::ops::Bound;
use std::rc::Rc;

use super::codec::{Dec, prefix_end};
use super::disk::{Entries, Keys, Staging};
use super::graph::GNode;
use super::state::{Meta, Registry};
use crate::interface::*;

/// Graph nodes and declarations as last committed, each cache cleared whole when it outgrows its bound.
#[derive(Default)]
pub struct Caches {
    pub graph: HashMap<NodeId, Rc<GNode>>,
    pub decls: HashMap<Name, Rc<Vec<(u64, Decl)>>>,
}

const GRAPH_CACHE: usize = 1 << 16;
const DECL_CACHE: usize = 1 << 10;
const BATCH: usize = 256;
/// The bytes of snapshot reads one operation remembers; past it, it forgets them all.
const READ_CACHE: usize = 8 << 20;
/// The bytes of entries an operation holds before it hands them to its stage.
const HELD: usize = 4 << 20;
/// The entities' summaries and composed values one operation remembers; past it, it forgets them all.
pub const MEMO: usize = 1 << 12;

/// Reads of the snapshot an operation made, so it reads each once.
#[derive(Default)]
struct Read {
    gets: HashMap<Vec<u8>, Option<Vec<u8>>>,
    scans: HashMap<(Vec<u8>, Vec<u8>, usize, bool), Entries>,
    bytes: usize,
}

impl Read {
    fn room(&mut self, n: usize) {
        self.bytes += n;
        if self.bytes > READ_CACHE {
            self.gets.clear();
            self.scans.clear();
            self.bytes = n;
        }
    }
}

/// A component's value at a node, of an entity, as of a view's `upto` and `at`.
pub type ValueAt = (NodeId, EntityId, Name, u64, u64);

pub fn storage(e: String) -> Error {
    Error::Storage(e)
}

/// What an operation reads under its own entries: a snapshot, or the stage a write derives on.
enum Base<'a> {
    Read(&'a dyn Keys),
    Stage(RefCell<&'a mut dyn Staging>),
}

impl Base<'_> {
    fn get(&self, key: &[u8]) -> std::result::Result<Option<Vec<u8>>, String> {
        match self {
            Base::Read(k) => k.get(key),
            Base::Stage(s) => s.borrow().get(key),
        }
    }

    fn scan(&self, start: &[u8], end: &[u8], limit: usize, rev: bool) -> std::result::Result<Entries, String> {
        match self {
            Base::Read(k) => k.scan(start, end, limit, rev),
            Base::Stage(s) => s.borrow().scan(start, end, limit, rev),
        }
    }
}

pub struct Tx<'a> {
    base: Base<'a>,
    over: BTreeMap<Vec<u8>, Option<Vec<u8>>>,
    held: usize,
    /// Whether some of its entries went to the stage: the shared caches may then be behind it.
    handed: bool,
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
    read: RefCell<Read>,
    pub sums: RefCell<HashMap<EntityId, Rc<super::cells::Sum>>>,
    /// Values composed since this operation last wrote.
    pub values: RefCell<HashMap<ValueAt, crate::rules::Merged>>,
}

impl<'a> Tx<'a> {
    /// An operation that only reads, on a snapshot.
    pub fn new(
        base: &'a dyn Keys,
        meta: Meta,
        reg: Rc<Registry>,
        run: &'a dyn Run,
        config: Config,
        cache: &'a RefCell<Caches>,
    ) -> Tx<'a> {
        Tx::on(Base::Read(base), meta, reg, run, config, cache)
    }

    /// An operation that writes, on the stage its record derives on.
    pub fn staged(
        stage: &'a mut dyn Staging,
        meta: Meta,
        reg: Rc<Registry>,
        run: &'a dyn Run,
        config: Config,
        cache: &'a RefCell<Caches>,
    ) -> Tx<'a> {
        Tx::on(Base::Stage(RefCell::new(stage)), meta, reg, run, config, cache)
    }

    fn on(
        base: Base<'a>,
        meta: Meta,
        reg: Rc<Registry>,
        run: &'a dyn Run,
        config: Config,
        cache: &'a RefCell<Caches>,
    ) -> Tx<'a> {
        Tx {
            base,
            over: BTreeMap::new(),
            held: 0,
            handed: false,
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
            read: RefCell::new(Read::default()),
            sums: RefCell::new(HashMap::new()),
            values: RefCell::new(HashMap::new()),
        }
    }

    pub fn call(&self, f: &Func, args: &[Value]) -> Result<Value> {
        self.run.run(f, args).map_err(Error::Failed)
    }

    pub fn get(&self, key: &[u8]) -> Result<Option<Vec<u8>>> {
        if let Some(v) = self.over.get(key) {
            return Ok(v.clone());
        }
        if let Some(v) = self.read.borrow().gets.get(key) {
            return Ok(v.clone());
        }
        let v = self.base.get(key).map_err(storage)?;
        let mut r = self.read.borrow_mut();
        r.room(key.len() + v.as_ref().map_or(0, |v| v.len()));
        r.gets.insert(key.to_vec(), v.clone());
        Ok(v)
    }

    fn base_scan(&self, start: &[u8], end: &[u8], limit: usize, rev: bool) -> Result<Vec<(Vec<u8>, Vec<u8>)>> {
        let k = (start.to_vec(), end.to_vec(), limit, rev);
        if let Some(v) = self.read.borrow().scans.get(&k) {
            return Ok(v.clone());
        }
        let v = self.base.scan(start, end, limit, rev).map_err(storage)?;
        let mut r = self.read.borrow_mut();
        r.room(v.iter().map(|(a, b)| a.len() + b.len()).sum::<usize>() + start.len() + end.len());
        r.scans.insert(k, v.clone());
        Ok(v)
    }

    pub fn has(&self, key: &[u8]) -> Result<bool> {
        Ok(self.get(key)?.is_some())
    }

    pub fn put(&mut self, key: Vec<u8>, value: Vec<u8>) {
        self.held += key.len() + value.len();
        self.over.insert(key, Some(value));
        self.wrote_one();
    }

    pub fn del(&mut self, key: Vec<u8>) {
        self.held += key.len();
        self.over.insert(key, None);
        self.wrote_one();
    }

    fn wrote_one(&mut self) {
        self.values.get_mut().clear();
        if self.held > HELD {
            self.hand_over();
        }
    }

    /// Hands what it holds to its stage, when it has one.
    fn hand_over(&mut self) {
        let Base::Stage(s) = &self.base else { return };
        let mut s = s.borrow_mut();
        for (k, v) in std::mem::take(&mut self.over) {
            match v {
                Some(v) => s.put(&k, v),
                None => s.del(&k),
            }
        }
        self.held = 0;
        self.handed = true;
        *self.read.get_mut() = Read::default();
    }

    pub fn wrote(&self) -> bool {
        self.handed || !self.over.is_empty()
    }

    /// Ends the write of the record at `pos`, `len` bytes long: its entries, its tags and the records it
    /// released go to its stage.
    pub fn settle(mut self, pos: u64, len: u64) {
        for t in std::mem::take(&mut self.tags) {
            let mut k = t;
            k.extend_from_slice(&pos.to_be_bytes());
            self.put(k, len.to_be_bytes().to_vec());
        }
        self.hand_over();
        let releases = std::mem::take(&mut self.releases);
        if let Base::Stage(s) = &self.base {
            let mut s = s.borrow_mut();
            for (p, l) in releases {
                s.put(&super::keys::released(p), Vec::new());
                s.release(p, l);
            }
        }
    }

    /// Up to `limit` live entries of `[start, end)`, from the end when `rev`, this operation's writes over the
    /// snapshot's.
    pub fn scan(&self, start: &[u8], end: &[u8], limit: usize, rev: bool) -> Result<Vec<(Vec<u8>, Vec<u8>)>> {
        let mut out = Vec::new();
        let (mut lo, mut hi) = (start.to_vec(), end.to_vec());
        while out.len() < limit && lo < hi {
            let want = (limit - out.len()).min(BATCH);
            let base = self.base_scan(&lo, &hi, want, rev)?;
            let exhausted = base.len() < want;
            let (olo, ohi) = match (exhausted, base.last()) {
                (false, Some((k, _))) if !rev => (lo.clone(), Bound::Included(k.clone())),
                (false, Some((k, _))) => (k.clone(), Bound::Excluded(hi.clone())),
                _ => (lo.clone(), Bound::Excluded(hi.clone())),
            };
            let mut over: Vec<(&Vec<u8>, &Option<Vec<u8>>)> = self.over.range((Bound::Included(olo), ohi)).collect();
            if rev {
                over.reverse();
            }
            let (mut b, mut o) = (base.into_iter().peekable(), over.into_iter().peekable());
            let mut last: Option<Vec<u8>> = None;
            while out.len() < limit {
                let take_over = match (b.peek(), o.peek()) {
                    (None, None) => break,
                    (Some(_), None) => false,
                    (None, Some(_)) => true,
                    (Some((bk, _)), Some((ok, _))) => {
                        if bk == *ok {
                            b.next();
                            true
                        } else {
                            (*ok < bk) != rev
                        }
                    }
                };
                if take_over {
                    let (k, v) = o.next().unwrap();
                    last = Some(k.clone());
                    if let Some(v) = v {
                        out.push((k.clone(), v.clone()));
                    }
                } else {
                    let (k, v) = b.next().unwrap();
                    last = Some(k.clone());
                    out.push((k, v));
                }
            }
            if exhausted || out.len() >= limit {
                break;
            }
            match last {
                Some(k) if !rev => {
                    lo = k;
                    lo.push(0);
                }
                Some(k) => hi = k,
                None => break,
            }
        }
        Ok(out)
    }

    pub fn scan_prefix(&self, prefix: &[u8], limit: usize, rev: bool) -> Result<Vec<(Vec<u8>, Vec<u8>)>> {
        self.scan(prefix, &prefix_end(prefix), limit, rev)
    }

    /// Every live entry under `prefix`. For tables bounded by what one entity, node or cell holds.
    pub fn all(&self, prefix: &[u8]) -> Result<Vec<(Vec<u8>, Vec<u8>)>> {
        self.scan_prefix(prefix, usize::MAX, false)
    }

    /// The last entry of `[start, end)`.
    pub fn last_in(&self, start: &[u8], end: &[u8]) -> Result<Option<(Vec<u8>, Vec<u8>)>> {
        Ok(self.scan(start, end, 1, true)?.pop())
    }

    pub fn first_in(&self, start: &[u8], end: &[u8]) -> Result<Option<(Vec<u8>, Vec<u8>)>> {
        Ok(self.scan(start, end, 1, false)?.pop())
    }

    /// Deletes every entry under `prefix`.
    pub fn del_prefix(&mut self, prefix: &[u8]) -> Result<()> {
        for (k, _) in self.all(prefix)? {
            self.del(k);
        }
        Ok(())
    }

    pub fn cached_node(
        &self,
        n: NodeId,
        key: &[u8],
        decode: impl Fn(&[u8]) -> Dec<GNode>,
    ) -> Result<Option<Rc<GNode>>> {
        if let Some(v) = self.over.get(key) {
            return v.as_deref().map(|b| decode(b).map(Rc::new)).transpose();
        }
        if self.handed {
            return self.get(key)?.map(|b| decode(&b).map(Rc::new)).transpose();
        }
        if let Some(g) = self.cache.borrow().graph.get(&n) {
            return Ok(Some(g.clone()));
        }
        let Some(b) = self.base.get(key).map_err(storage)? else {
            return Ok(None);
        };
        let g = Rc::new(decode(&b)?);
        let mut c = self.cache.borrow_mut();
        if c.graph.len() >= GRAPH_CACHE {
            c.graph.clear();
        }
        c.graph.insert(n, g.clone());
        Ok(Some(g))
    }

    /// The component's declarations, each from the position it was made at.
    pub fn decls(&self, c: &str) -> Result<Rc<Vec<(u64, Decl)>>> {
        let prefix = super::keys::decls(c);
        let mine = self.handed || self.over.range(prefix.clone()..prefix_end(&prefix)).next().is_some();
        if !mine && let Some(d) = self.cache.borrow().decls.get(c) {
            return Ok(d.clone());
        }
        let mut out = Vec::new();
        for (k, v) in self.all(&prefix)? {
            let pos = super::codec::u64_of(&k[k.len() - 8..])?;
            out.push((pos, super::state::decode_decl(&v)?));
        }
        let out = Rc::new(out);
        if !mine {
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
        self.tags.insert(super::keys::recent(e));
    }
}
