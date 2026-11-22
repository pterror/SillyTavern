//! Index rows. A row is `(key, entity, node)`, kept once for the node whose own change (or merge) gave it, so a
//! branch costs nothing until it changes something indexed. Rows of presence and of declared indexes carry the
//! positions they held between, so a read as of any position reads the rows there were then; rows of built
//! indexes are current only.
//!
//! Each index keeps, per row, `I | id | key | entity | node -> from`; per cell, `B | id | entity | node` with
//! its current keys; and, for those with history, each closed row both by key (`H`) and by cell (`RH`).

use std::collections::{BTreeMap, BTreeSet};

use super::cells::{Dirty, Rewrites, View};
use super::codec::{Enc, R, Sink, W, corrupt, prefix_end, sort_key, u64_of, value_bytes};
use super::disk::{Keys, Staging};
use super::keys;
use super::state::{BuiltState, Ix, Kind};
use super::tx::Tx;
use crate::interface::*;
use crate::rules;

/// The key of a presence row.
pub const PRESENT: &[u8] = &[1];

/// The current rows of a cell in one index: each key with the position it holds from.
pub type Back = Vec<(Vec<u8>, u64)>;

/// A cell's current rows, as their entry keeps them.
struct Backs<'a>(&'a Back);

impl Enc for Backs<'_> {
    fn enc<S: Sink>(&self, w: &mut W<S>) {
        w.var(self.0.len() as u64);
        for (k, f) in self.0 {
            w.bytes(k).var(*f);
        }
    }
}

fn decode_back(b: &[u8]) -> Result<Back> {
    let mut r = R::new(b);
    let n = r.var()?;
    (0..n).map(|_| Ok((r.bytes()?.to_vec(), r.var()?))).collect()
}

pub fn node_at_end(k: &[u8]) -> Result<NodeId> {
    u64_of(&k[k.len() - 8..]).map(NodeId)
}

impl<K: Keys> Tx<'_, K> {
    pub fn new_ix(&mut self, ix: Ix) -> u64 {
        let id = self.meta.idxs;
        self.meta.idxs += 1;
        self.registry().ix.insert(id, ix);
        self.reg_dirty.insert(id);
        id
    }

    pub fn presence_id(&mut self, c: &str) -> u64 {
        match self.reg.find(Kind::Presence, Some(c), None) {
            Some(id) => id,
            None => self.new_ix(Ix {
                kind: Kind::Presence,
                comp: Some(c.into()),
                index: None,
                built: None,
            }),
        }
    }

    pub fn declared_id(&mut self, c: &str, i: &Index) -> u64 {
        match self.reg.find(Kind::Declared, Some(c), Some(i)) {
            Some(id) => id,
            None => self.new_ix(Ix {
                kind: Kind::Declared,
                comp: Some(c.into()),
                index: Some(i.clone()),
                built: None,
            }),
        }
    }

    /// The indexes of `c`'s values a write keeps current: declared now, and built.
    pub fn comp_indexes(&mut self, c: &str) -> Result<Vec<(u64, Index, Kind)>> {
        let mut out = Vec::new();
        if let Some(s) = self.decl(c)?.and_then(|d| d.schema) {
            for i in s.indexes {
                if !matches!(i, Index::List { .. } | Index::Order(_)) {
                    let id = self.declared_id(c, &i);
                    out.push((id, i, Kind::Declared));
                }
            }
        }
        for (id, x) in self.reg.of(c) {
            if x.kind == Kind::Built {
                out.push((id, x.index.clone().unwrap(), Kind::Built));
            }
        }
        Ok(out)
    }

    pub fn back(&self, id: u64, e: EntityId, x: NodeId) -> Result<Back> {
        match self.get(&keys::back(id, e, x))? {
            Some(b) => decode_back(&b),
            None => Ok(vec![]),
        }
    }

    /// Sets the rows the entity has at `x` in index `id` from this position on.
    pub fn set_rows(&mut self, id: u64, e: EntityId, x: NodeId, mut new: Vec<Vec<u8>>, hist: bool) -> Result<()>
    where
        K: Staging,
    {
        new.sort();
        new.dedup();
        let old = self.back(id, e, x)?;
        if old.len() == new.len() && old.iter().all(|(k, _)| new.binary_search(k).is_ok()) {
            return Ok(());
        }
        let pos = self.last;
        let mut back: Back = Vec::new();
        for (k, from) in &old {
            if new.binary_search(k).is_ok() {
                back.push((k.clone(), *from));
                continue;
            }
            self.del(keys::row(id, k, e, x));
            if hist && *from < pos {
                self.close_row(id, e, x, k, *from, pos);
            }
        }
        for k in &new {
            if !old.iter().any(|(o, _)| o == k) {
                self.put(keys::row(id, k, e, x), &pos.to_be_bytes());
                back.push((k.clone(), pos));
            }
        }
        if back.is_empty() {
            self.del(keys::back(id, e, x));
        } else {
            self.put_enc(keys::back(id, e, x), &Backs(&back));
            self.put(keys::xcell(x, e), &[]);
            self.put(keys::exnode(e, x), &[]);
        }
        if let Some(b) = self.registry().ix.get_mut(&id).and_then(|i| i.built.as_mut()) {
            b.writes += 1;
            let size = |k: &[u8]| k.len() as u64 + 16;
            b.bytes = (b.bytes + new.iter().map(|k| size(k)).sum::<u64>())
                .saturating_sub(old.iter().map(|k| size(&k.0)).sum::<u64>());
            self.reg_dirty.insert(id);
        }
        Ok(())
    }

    /// The nodes holding rows for the entity in index `id` now.
    pub fn row_nodes(&self, id: u64, e: EntityId) -> Result<Vec<NodeId>> {
        self.all(&keys::backs_of(id, e))?
            .into_iter()
            .map(|(k, _)| node_at_end(&k))
            .collect()
    }

    /// Sets the rows of the entity's `c` at `x` in every index, list and order, from what it holds there now.
    pub fn derive_cell(&mut self, e: EntityId, c: &str, x: NodeId) -> Result<()>
    where
        K: Staging,
    {
        let vals = self.row_values(e, c, x)?;
        let pid = self.presence_id(c);
        let present = if vals.is_empty() {
            vec![]
        } else {
            vec![PRESENT.to_vec()]
        };
        self.set_rows(pid, e, x, present, true)?;
        for (id, index, kind) in self.comp_indexes(c)? {
            let keys = self.keys_for(&index, &vals)?;
            self.set_rows(id, e, x, keys, kind == Kind::Declared)?;
        }
        self.derive_list(e, c, x, &vals)?;
        let orders: Vec<u64> = self.reg.orders().map(|o| o.0).collect();
        for o in orders {
            self.order_rows(o, e, Some(x))?;
        }
        Ok(())
    }

    pub fn keys_for(&self, index: &Index, vals: &[Value]) -> Result<Vec<Vec<u8>>> {
        let mut out = Vec::new();
        for v in vals {
            for k in rules::index_keys(index, v, &|f, a| self.call(f, a))? {
                out.push(value_bytes(&k));
            }
        }
        Ok(out)
    }

    /// Sets the entity's rows in order index `o`, at `only` or at every node that may hold one.
    pub fn order_rows(&mut self, o: u64, e: EntityId, only: Option<NodeId>) -> Result<()>
    where
        K: Staging,
    {
        let Some(Index::Order(order)) = self.reg.ix.get(&o).and_then(|i| i.index.clone()) else {
            return Err(corrupt("an order index without an order"));
        };
        let comps = self.comps_of(e)?;
        let nodes: Vec<NodeId> = match only {
            Some(x) => vec![x],
            None => {
                let mut ns = BTreeSet::new();
                for c in &comps {
                    let pid = self.presence_id(c);
                    ns.extend(self.row_nodes(pid, e)?);
                }
                ns.extend(self.row_nodes(o, e)?);
                ns.into_iter().collect()
            }
        };
        let desc: Vec<bool> = order.iter().map(|s| s.desc).collect();
        for x in nodes {
            let mut holds = false;
            if self.exists(x)? {
                for c in &comps {
                    let pid = self.presence_id(c);
                    if !self.back(pid, e, x)?.is_empty() {
                        holds = true;
                        break;
                    }
                }
            }
            let keys = if holds {
                vec![sort_key(&self.order_keys(&order, e, x, self.now_view())?, &desc)]
            } else {
                vec![]
            };
            self.set_rows(o, e, x, keys, false)?;
        }
        Ok(())
    }

    pub fn order_keys(&self, order: &[Sort], e: EntityId, x: NodeId, v: View) -> Result<Vec<Value>> {
        let mut sides = |c: &str| Ok(self.read(x, e, c, v)?.sides());
        rules::sort_keys(order, &mut sides, &|f, a| self.call(f, a))
    }

    /// The nodes whose rows for the entity's `c` a change at `x` may change: `x` and every node under it that holds
    /// rows or may come to (its changes, the merges where a change of it meets another side, and its rows).
    pub fn reached(&mut self, e: EntityId, c: &str, x: NodeId) -> Result<Vec<NodeId>> {
        let mut ns: BTreeSet<NodeId> = self.cell_nodes(e, c)?.into_iter().collect();
        ns.extend(self.merges_of(e, c)?);
        let pid = self.presence_id(c);
        ns.extend(self.row_nodes(pid, e)?);
        ns.extend(self.list_row_nodes(c, e)?);
        let orders: Vec<u64> = self.reg.orders().map(|o| o.0).collect();
        for o in orders {
            ns.extend(self.row_nodes(o, e)?);
        }
        let mut out = Vec::new();
        for y in ns {
            if y != x && self.is_ancestor(x, y)? {
                out.push(y);
            }
        }
        out.push(x);
        Ok(out)
    }

    /// Brings the rows of what changed up to date, in (node, entity) order.
    pub fn derive(&mut self, dirty: Dirty) -> Result<()>
    where
        K: Staging,
    {
        let mut cells: Vec<(NodeId, EntityId, Name)> = Vec::new();
        for (e, c, x) in dirty {
            let cs: Vec<Name> = match c {
                Some(c) => vec![c],
                None => self.comps_of(e)?,
            };
            for c in cs {
                for y in self.reached(e, &c, x)? {
                    cells.push((y, e, c.clone()));
                }
            }
        }
        cells.sort();
        cells.dedup();
        for (x, e, c) in cells {
            self.derive_cell(e, &c, x)?;
        }
        Ok(())
    }

    /// Rows of history `rewrites` took away: each entity's component reads anew as of every position from the
    /// rewrite's on, and its rows' history from there is made again from what it reads.
    pub fn rederive(&mut self, rewrites: Rewrites) -> Result<()>
    where
        K: Staging,
    {
        let mut todo: BTreeMap<(EntityId, Name), u64> = BTreeMap::new();
        for (e, c, lo) in rewrites {
            let cs = match c {
                Some(c) => vec![c],
                None => self.comps_of(e)?,
            };
            for c in cs {
                let at = todo.entry((e, c)).or_insert(lo);
                *at = (*at).min(lo);
            }
        }
        for ((e, c), lo) in todo {
            self.rederive_cell(e, &c, lo)?;
        }
        Ok(())
    }

    /// Every node that holds or held rows for the entity's `c`, or may come to.
    fn history_nodes(&mut self, e: EntityId, c: &str) -> Result<Vec<NodeId>> {
        let mut ns: BTreeSet<NodeId> = self.cell_nodes(e, c)?.into_iter().collect();
        ns.extend(self.merges_of(e, c)?);
        let prefix = keys::exnodes(e);
        for (k, _) in self.all(&prefix)? {
            ns.insert(node_at_end(&k)?);
        }
        Ok(ns.into_iter().collect())
    }

    /// Up to `limit` positions from `from` on the value of the entity's `c` may change at, in order: those of the
    /// entity's log entries (its changes, reverts and markers, whose positions are those of every toggle and result
    /// of its changes too), and the component's declarations'.
    fn events_from(&self, e: EntityId, c: &str, from: u64, limit: usize) -> Result<Vec<u64>> {
        let prefix = keys::eposes(e);
        let mut start = prefix.clone();
        start.extend_from_slice(&from.to_be_bytes());
        let mut got = Vec::new();
        self.visit(&start, &prefix_end(&prefix), false, |k, _| {
            got.push(u64_of(&k[k.len() - 8..]));
            got.len() < limit
        })?;
        let mut out: Vec<u64> = got.into_iter().collect::<Result<_>>()?;
        let upto = if out.len() == limit {
            *out.last().unwrap()
        } else {
            u64::MAX
        };
        out.extend(self.decls(c)?.iter().map(|d| d.0).filter(|p| *p >= from && *p <= upto));
        out.sort();
        out.dedup();
        Ok(out)
    }

    /// Makes the rows' history of the entity's `c` again from `lo` on, from what it reads as of each position its
    /// value may change at, holding only the rows of one value at a time.
    fn rederive_cell(&mut self, e: EntityId, c: &str, lo: u64) -> Result<()>
    where
        K: Staging,
    {
        // The positions held at once, so remaking a long history holds a bounded number of them.
        const BATCH: usize = 256;
        let pid = self.presence_id(c);
        let mut ids: Vec<(u64, Option<Index>)> = vec![(pid, None)];
        for (id, x) in self.reg.of(c) {
            if x.kind == Kind::Declared {
                ids.push((id, x.index.clone()));
            }
        }
        let decls = self.decls(c)?;
        let declared_at = |i: &Index, t: u64| {
            decls
                .iter()
                .rev()
                .find(|d| d.0 <= t)
                .and_then(|d| d.1.schema.as_ref())
                .is_some_and(|s| s.indexes.contains(i))
        };
        let now = self.last;
        for y in self.history_nodes(e, c)? {
            let made = self.gnode(y)?.map(|g| g.made);
            let mut open: Vec<BTreeMap<Vec<u8>, u64>> = Vec::with_capacity(ids.len());
            for (id, _) in &ids {
                open.push(self.cut_history(*id, e, y, lo)?);
            }
            let mut first = true;
            let mut next = lo;
            'times: loop {
                let mut ts = self.events_from(e, c, next, BATCH)?;
                let more = ts.len() >= BATCH;
                if first {
                    ts.push(lo);
                }
                if let Some(m) = made
                    && m >= next
                    && (!more || ts.last().is_some_and(|l| m <= *l))
                {
                    ts.push(m);
                }
                ts.sort();
                ts.dedup();
                for &t in &ts {
                    if t > now {
                        break 'times;
                    }
                    let vals = if made.is_some() {
                        self.row_values_at(e, c, y, View::asof(t))?
                    } else {
                        vec![]
                    };
                    for (i, (id, index)) in ids.iter().enumerate() {
                        let ks: BTreeSet<Vec<u8>> = match index {
                            None if !vals.is_empty() => [PRESENT.to_vec()].into(),
                            None => BTreeSet::new(),
                            Some(ix) if declared_at(ix, t) => self.keys_for(ix, &vals)?.into_iter().collect(),
                            Some(_) => BTreeSet::new(),
                        };
                        let gone: Vec<Vec<u8>> = open[i].keys().filter(|k| !ks.contains(*k)).cloned().collect();
                        for k in gone {
                            let from = open[i].remove(&k).unwrap();
                            if first || from < t {
                                self.close_row(*id, e, y, &k, from, t);
                            }
                        }
                        if first {
                            open[i].retain(|k, _| ks.contains(k));
                        }
                        for k in ks {
                            open[i].entry(k).or_insert(t);
                        }
                    }
                    first = false;
                }
                match ts.last() {
                    Some(l) if more => next = l + 1,
                    _ => break,
                }
            }
            for (i, (id, _)) in ids.iter().enumerate() {
                let back: Back = std::mem::take(&mut open[i]).into_iter().collect();
                for (k, from) in &back {
                    self.put(keys::row(*id, k, e, y), &from.to_be_bytes());
                }
                if !back.is_empty() {
                    self.put_enc(keys::back(*id, e, y), &Backs(&back));
                    self.put(keys::xcell(y, e), &[]);
                    self.put(keys::exnode(e, y), &[]);
                }
            }
        }
        for y in self.history_nodes(e, c)? {
            self.derive_cell(e, c, y)?;
        }
        self.check_from(e, lo)
    }

    /// Takes away the rows' history of the cell in index `id` from `lo` on, giving the rows that held at `lo` from
    /// before it, each with the position it held from.
    fn cut_history(&mut self, id: u64, e: EntityId, y: NodeId, lo: u64) -> Result<BTreeMap<Vec<u8>, u64>>
    where
        K: Staging,
    {
        let mut earlier = BTreeMap::new();
        let prefix = keys::rhists(id, e, y);
        let mut start = prefix.clone();
        start.extend_from_slice(&(lo + 1).to_be_bytes());
        let mut closed = Vec::new();
        self.visit(&start, &prefix_end(&prefix), false, |k, _| {
            closed.push(k.to_vec());
            true
        })?;
        for k in closed {
            let at = prefix.len();
            let from = u64_of(&k[at + 8..at + 16])?;
            let key = k[at + 16..].to_vec();
            self.del(keys::hist(id, &key, e, y, from));
            self.del(k);
            if from < lo {
                earlier.insert(key, from);
            }
        }
        for (k, from) in self.back(id, e, y)? {
            self.del(keys::row(id, &k, e, y));
            if from < lo {
                earlier.insert(k, from);
            }
        }
        self.del(keys::back(id, e, y));
        Ok(earlier)
    }

    /// Keeps a row of index `id` that held from `from` until `to` as closed.
    fn close_row(&mut self, id: u64, e: EntityId, y: NodeId, k: &[u8], from: u64, to: u64)
    where
        K: Staging,
    {
        if from < to {
            self.put(keys::hist(id, k, e, y, from), &to.to_be_bytes());
            self.put(keys::rhist(id, e, y, to, from, k), &[]);
        }
    }

    /// Every cell of `c` that holds rows, or may: each entity's changes, the merges beside them, its rows and its
    /// list rows.
    /// Every (node, entity) holding or that held rows of `c`, or may come to.
    pub fn cells_of(&mut self, c: &str) -> Result<Vec<(NodeId, EntityId)>> {
        let prefix = keys::compes(c);
        let ents: Vec<EntityId> = self
            .all(&prefix)?
            .into_iter()
            .map(|(k, _)| u64_of(&k[k.len() - 8..]).map(EntityId))
            .collect::<Result<_>>()?;
        let mut out = Vec::new();
        for e in ents {
            out.extend(self.rows_nodes(c, e)?.into_iter().map(|x| (x, e)));
        }
        out.sort();
        Ok(out)
    }

    /// The nodes the entity holds or held rows of `c` at, or may come to.
    fn rows_nodes(&mut self, c: &str, e: EntityId) -> Result<BTreeSet<NodeId>> {
        let pid = self.presence_id(c);
        let mut ns: BTreeSet<NodeId> = self.cell_nodes(e, c)?.into_iter().collect();
        ns.extend(self.merges_of(e, c)?);
        ns.extend(self.row_nodes(pid, e)?);
        ns.extend(self.list_row_nodes(c, e)?);
        Ok(ns)
    }

    /// Takes a declaration's change of `c`'s schema into the registry: the indexes it declares get entries, and the
    /// built ones it declares go. Each entity's rows are made again by [`Tx::rebuild_entity`].
    pub fn reindex(&mut self, c: &str) -> Result<()>
    where
        K: Staging,
    {
        let declared: Vec<Index> = self.decl(c)?.and_then(|d| d.schema).map_or(vec![], |s| s.indexes);
        for i in &declared {
            if !matches!(i, Index::List { .. } | Index::Order(_)) {
                self.declared_id(c, i);
            }
        }
        let built: Vec<(u64, Index)> = self
            .reg
            .of(c)
            .filter(|(_, x)| x.kind == Kind::Built)
            .map(|(id, x)| (id, x.index.clone().unwrap()))
            .collect();
        for (id, i) in built {
            if declared.contains(&i) {
                self.drop_ix(id);
            } else if let Some(b) = self.registry().ix.get_mut(&id).and_then(|x| x.built.as_mut())
                && !b.current
            {
                b.done = None;
                self.reg_dirty.insert(id);
            }
        }
        Ok(())
    }

    /// Makes the entity's rows of `c` again as the rebuild `r` asks: their history from the declaration on.
    pub fn rebuild_entity(&mut self, c: &str, r: &super::state::Rebuild, e: EntityId) -> Result<()>
    where
        K: Staging,
    {
        if !self.has(&keys::compe(c, e))? {
            return Ok(());
        }
        let lo = r.from;
        self.rederive(vec![(e, Some(c.into()), lo)])?;
        for x in self.rows_nodes(c, e)? {
            self.derive_cell(e, c, x)?;
        }
        Ok(())
    }

    /// Takes a built index out of the registry; its rows are swept in bounded steps.
    pub fn drop_ix(&mut self, id: u64)
    where
        K: Staging,
    {
        self.registry().ix.remove(&id);
        self.reg_dirty.insert(id);
        self.put(keys::dropped(id), &[]);
    }

    pub fn built_state(&self, id: u64) -> Option<&BuiltState> {
        self.reg.ix.get(&id)?.built.as_ref()
    }
}
