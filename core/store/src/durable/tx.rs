//! One operation on the keyspace: a read on a view, or a write on the stage its commit derives on, which holds what
//! it wrote over what it read from; its entries and records go to the log as one commit only when every part of it
//! succeeded.

use std::collections::{BTreeSet, HashMap};
use std::hash::{BuildHasherDefault, Hasher};
use std::sync::Arc;
use std::sync::atomic::{AtomicU64, Ordering};

use super::codec::{Dec, Enc, Fill, W, prefix_end};
use super::disk::{Keys, Staging};
use super::graph::GNode;
use super::keys;
use super::state::{Meta, Registry};
use crate::interface::*;

/// Hashes the store's own ids (entities, nodes) for its maps in memory: ids the store hands out in order, which no
/// outside input chooses. Maps keyed by anything a module names use the standard hasher.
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

/// What one operation decodes and encodes by: the content ids of the values it read back, by where their subtrees
/// are, so encoding a value made from them names those subtrees by id; and `ns`, the open store's own namespace in
/// the engine's cache, where graph nodes are kept (`None` while a replay derives, which keeps only content nodes).
/// The ids live as long as the operation, which holds each value it names, so no address is reused meanwhile.
#[derive(Clone, Copy)]
pub struct Decoded<'a> {
    pub ids: &'a Ids,
    pub ns: Option<u64>,
}

/// The content ids of values one operation read back, by the address of their subtrees, with the values.
pub type Ids = std::cell::RefCell<HashMap<usize, (st_core_value::tree::Id, Value)>>;

/// What kind of entry a key of the cache names: the first byte of every key the store gives it.
pub mod entry {
    /// A content node's encoding, by content id.
    pub const NODE: u8 = b'V';
    pub const GRAPH: u8 = b'G';
}

/// A namespace no other open store has.
pub fn namespace() -> u64 {
    static NEXT: AtomicU64 = AtomicU64::new(1);
    NEXT.fetch_add(1, Ordering::Relaxed)
}

impl Decoded<'_> {
    /// A key under this store's namespace; `None` when it has none.
    pub fn own(&self, kind: u8, rest: &[u8]) -> Option<Vec<u8>> {
        let ns = self.ns?;
        let mut k = Vec::with_capacity(9 + rest.len());
        k.push(kind);
        k.extend_from_slice(&ns.to_be_bytes());
        k.extend_from_slice(rest);
        Some(k)
    }
}

pub fn storage(e: String) -> Error {
    Error::Storage(e)
}

/// What a record of this write keeps that history may still hold, so the record is released only once none of it
/// is left.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Holder {
    /// Nothing: the record is released as the write commits.
    None,
    /// What the position did to an entity, while its position stays in the entity's index.
    Entity(EntityId),
    /// A node of the graph, while it stays.
    Node(NodeId),
    /// A blob's bytes, while the blob is kept.
    Blob(Hash),
    /// What history keeps for good: a declaration, or the mark of a purge.
    Kept,
}

pub struct Tx<'a, K: Keys> {
    base: &'a mut K,
    wrote: bool,
    /// Whether it wrote graph nodes, which the cache then may not hold as it reads them.
    wrote_graph: bool,
    /// The last position this operation reads as of: on a write, its own latest once it took one.
    pub last: u64,
    /// The position of the record a write is in, whether a step took it, and what it holds.
    current: u64,
    claimed: bool,
    holder: Holder,
    /// At a replay, the lengths of the records read to their end and not yet ended here; at a commit, none: the
    /// stage tells.
    pub replay_lens: Option<super::ops::ReplayLens>,
    /// Whether what this write takes away must leave the log and every run.
    pub purging: bool,
    pub meta: Meta,
    pub reg: Arc<Registry>,
    pub run: &'a dyn Run,
    pub config: Config,
    decoded: Decoded<'a>,
    /// Indexes whose registry entry this operation changed.
    pub reg_dirty: BTreeSet<u64>,
    /// Blobs and holds a step left unnamed, to collect.
    pub unkept: Vec<Kept>,
    /// Graph nodes this operation took out, which the cache forgets once it commits.
    pub gone_nodes: Vec<NodeId>,
    /// The live watches, and the events this operation's steps gave them.
    pub live: Vec<(WatchId, super::watch::Watch)>,
    pub emitted: Vec<(WatchId, Event)>,
    /// The keys of list links this position set, with the position: the first set at a position keeps what the
    /// link was before it.
    set_now: (u64, std::collections::HashSet<Vec<u8>>),
    /// While a record's frame is being written: the value nodes its stretch of the write touched, and whether each
    /// was stored before.
    pub touched: Option<HashMap<st_core_value::tree::Id, bool>>,
    /// The components of the entity this operation read last, at one node and view, as composed, until it reads
    /// another or writes: one row of a query reads its entity's components for its condition, its presence and its
    /// order.
    read_last: std::cell::RefCell<Option<ReadLast>>,
}

struct ReadLast {
    n: NodeId,
    e: EntityId,
    v: super::cells::View,
    comps: Vec<(Name, crate::rules::Merged)>,
}

impl<'a, K: Keys> Tx<'a, K> {
    /// An operation reading as of `last`; a write's first record is at `last + 1`.
    pub fn new(
        base: &'a mut K,
        last: u64,
        meta: Meta,
        reg: Arc<Registry>,
        run: &'a dyn Run,
        config: Config,
        decoded: Decoded<'a>,
    ) -> Tx<'a, K> {
        Tx {
            base,
            wrote: false,
            wrote_graph: false,
            last,
            current: last + 1,
            claimed: false,
            holder: Holder::None,
            replay_lens: None,
            purging: false,
            meta,
            reg,
            run,
            config,
            decoded,
            reg_dirty: BTreeSet::new(),
            unkept: Vec::new(),
            gone_nodes: Vec::new(),
            live: Vec::new(),
            emitted: Vec::new(),
            set_now: (0, std::collections::HashSet::new()),
            touched: None,
            read_last: std::cell::RefCell::new(None),
        }
    }

    /// The entity's component as this operation composed it last, at `n` as of `v`, while it has read nothing of
    /// another entity and written nothing since.
    pub fn read_again(&self, n: NodeId, e: EntityId, c: &str, v: super::cells::View) -> Option<crate::rules::Merged> {
        let last = self.read_last.borrow();
        let r = last.as_ref().filter(|r| r.n == n && r.e == e && r.v == v)?;
        r.comps.iter().find(|x| &*x.0 == c).map(|x| x.1.clone())
    }

    pub fn read_now(&self, n: NodeId, e: EntityId, c: &str, v: super::cells::View, m: &crate::rules::Merged) {
        let mut last = self.read_last.borrow_mut();
        match last.as_mut().filter(|r| r.n == n && r.e == e && r.v == v) {
            Some(r) => r.comps.push((c.into(), m.clone())),
            None => {
                *last = Some(ReadLast {
                    n,
                    e,
                    v,
                    comps: vec![(c.into(), m.clone())],
                })
            }
        }
    }

    pub fn decoded(&self) -> Decoded<'a> {
        self.decoded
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

    /// The record at `pos`; `None` once it was released.
    pub fn record_at(&self, pos: u64) -> Result<Option<Vec<u8>>> {
        self.base.read_record(pos).map_err(storage)
    }

    /// Calls `f` with each record after `pos` in position order, released ones left out, until it returns false.
    pub fn visit_records(&self, pos: u64, f: impl FnMut(u64, &[u8]) -> bool) -> Result<()> {
        self.base.visit_records(pos, f).map_err(storage)
    }

    pub fn wrote(&self) -> bool {
        self.wrote
    }

    fn wrote_key(&mut self, key: &[u8]) {
        self.wrote = true;
        *self.read_last.get_mut() = None;
        if key.first() == Some(&keys::GNODE) {
            self.wrote_graph = true;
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

    pub fn cached_node(&self, n: NodeId, decode: impl Fn(&[u8]) -> Dec<GNode>) -> Result<Option<K::Cached<GNode>>> {
        let key = (!self.wrote_graph).then(|| self.decoded.own(entry::GRAPH, &n.0.to_be_bytes())).flatten();
        let read = |tx: &Self| -> Result<Option<GNode>> {
            tx.get_with(&keys::gnode(n), |b| b.map(&decode).transpose())?
        };
        match key {
            Some(key) => {
                if let Some(g) = self.base.cached::<GNode>(&key) {
                    return Ok(Some(g));
                }
                Ok(read(self)?.map(|g| self.base.cache(&key, g)))
            }
            None => Ok(read(self)?.map(|g| self.base.uncached(g))),
        }
    }

    /// The component's declarations, each from the position it was made at.
    pub fn decls(&self, c: &str) -> Arc<Vec<(u64, Decl)>> {
        self.reg.decls.get(c).cloned().unwrap_or_default()
    }

    pub fn registry(&mut self) -> &mut Registry {
        Arc::make_mut(&mut self.reg)
    }

    /// Whether this is the first time the current position sets `key`.
    pub fn first_set_now(&mut self, key: &[u8]) -> bool {
        if self.set_now.0 != self.last {
            self.set_now = (self.last, std::collections::HashSet::new());
        }
        self.set_now.1.insert(key.to_vec())
    }
}

impl<K: Staging> Tx<'_, K> {
    /// Takes the next position for a step of this write: the first part's, or a part begun after the last.
    pub fn take_pos(&mut self) -> Result<u64> {
        // A step encodes what it read itself; the ids of what earlier steps read are not kept past them, so an
        // operation of any number of steps holds the ids of one step's reads.
        self.decoded.ids.borrow_mut().clear();
        if self.claimed {
            let len = self.ended_len()?;
            self.end_record(len)?;
            self.current = self.base.take_position();
            self.base.record(&[super::ops::STEP]);
            self.holder = Holder::None;
        } else {
            self.current = self.base.take_position();
        }
        self.claimed = true;
        self.last = self.current;
        Ok(self.last)
    }

    /// The length of the part this write is in, which has ended.
    fn ended_len(&mut self) -> Result<u64> {
        match &self.replay_lens {
            None => Ok(self.base.record_len()),
            Some(l) => l
                .borrow_mut()
                .pop_front()
                .ok_or_else(|| super::codec::corrupt("a step before its record was read")),
        }
    }

    /// The position of the part this write is in now: the next to be given while it took none.
    pub fn record_pos(&self) -> u64 {
        self.current
    }

    /// Where this write's record goes.
    pub fn own_record(&self) -> super::disk::RecordAt {
        self.base.at()
    }

    /// Notes what the current part holds.
    pub fn hold(&mut self, h: Holder) {
        self.holder = h;
    }

    /// Releases the part at `pos`, `len` bytes long and tagged `tag`, once nothing history keeps holds it. The part
    /// this write is in is released as it ends, when nothing holds it then.
    pub fn release_record(&mut self, pos: u64, len: u64, tag: u64) {
        if pos < self.current {
            self.release_now(pos, len, tag);
        }
    }

    fn release_now(&mut self, pos: u64, len: u64, tag: u64) {
        if self.purging {
            self.base.purge(pos, len, tag);
        } else {
            self.base.release(pos, len, tag);
        }
    }

    /// The bytes of every released record tagged `tag` must leave the log.
    pub fn purge_tagged(&mut self, tag: u64) {
        self.base.purge_tagged(tag);
    }

    /// Ends the current record, `len` bytes long: its length goes where what holds it is kept, or the record is
    /// released when nothing does.
    fn end_record(&mut self, len: u64) -> Result<()> {
        let pos = self.current;
        let h = self.holder;
        let tag = match h {
            Holder::Entity(e) => e.0,
            _ => 0,
        };
        let held = match h {
            Holder::None => false,
            Holder::Kept => true,
            Holder::Entity(e) => {
                let k = keys::epos(e, pos);
                let held = self.has(&k)?;
                if held {
                    self.put(k, &super::codec::var_bytes(len));
                }
                held
            }
            Holder::Node(n) => self.node_len(n, pos, len)?,
            Holder::Blob(_) => return Err(super::codec::corrupt("a blob's bytes in a part of history")),
        };
        if !held {
            self.release_now(pos, len, tag);
        }
        Ok(())
    }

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

    /// Ends the write, its last part `len` bytes long (the stage's length of it at a commit). A write that took no
    /// position keeps its record only when a blob it put holds it. What took nothing away from the log and the runs
    /// forgets nothing.
    pub fn settle(mut self, len: Option<u64>) -> Result<()> {
        let len = match len {
            Some(l) => l,
            None => self.base.record_len(),
        };
        if self.claimed {
            self.end_record(len)?;
        } else if let Holder::Blob(h) = self.holder
            && self.blob_len(&h, self.base.at(), len)?
        {
            self.base.hold();
        }
        if self.purging {
            self.base.forget();
        }
        Ok(())
    }
}
