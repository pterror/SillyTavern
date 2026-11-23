//! Index rows, keyed by the paths of the graph. A node deciding an entity's value (see `cells`) holds a row for each
//! key where its keys differ from its first parent's: positive where it gains the key, negative where it loses it.
//! A query at a node reads the rows of the paths its first-parent ancestry crosses, each up to the depth it crosses
//! at, and the nearest row of an entity and key decides whether the entity has the key there; a branch costs nothing
//! until it changes something indexed, and no read checks a value.
//!
//! `R | id | path | key | entity | depth -> sign | from`; rows of presence and of declared indexes are kept once
//! closed, `H | id | path | key | entity | depth | from -> sign | to`, so a read as of a past position reads the rows
//! there were then. Ordered, composite and order indexes keep each deciding node's keys by entity too, a version
//! from each position they changed at (`B | id | entity | path | depth | from`), for a condition checked of one
//! entity; and every index keeps a count of each key's positive rows, which plans a conjunction.

use std::collections::{BTreeMap, BTreeSet};

use super::cells::{Dirty, Rewrites, View};
use super::codec::{R, W, corrupt, prefix_end, sort_key, u64_of, value_bytes};
use super::disk::{Keys, Staging};
use super::graph::GNode;
use super::keys;
use super::state::{BuiltState, Ix, Kind};
use super::tx::Tx;
use crate::interface::*;
use crate::rules;

/// The key of a presence row.
pub const PRESENT: &[u8] = &[1];

/// The key a text index holds for every text, beside its words' (a nil, which no word is).
pub const TEXT: &[u8] = &[0];

/// What an index's keys are of: a component's presence (no index) or one of its indexes, any component's presence,
/// or an order of entities.
#[derive(Clone, Debug, PartialEq)]
pub enum Of {
    Comp(Name, Option<Index>),
    Any,
    Order(Vec<Sort>),
}

impl Of {
    /// Whether it keeps each entity's keys by entity, for conditions that range over them.
    pub fn by_entity(&self) -> bool {
        matches!(
            self,
            Of::Comp(_, Some(Index::Ordered(_) | Index::Composite(_))) | Of::Order(_)
        )
    }
}

/// An index a write keeps rows of, and whether its rows keep history.
#[derive(Clone, Debug)]
pub struct Kept {
    pub id: u64,
    pub of: Of,
    pub hist: bool,
}

/// A node's rows: each key it differs from its first parent by, positive or negative.
type Delta = BTreeMap<Vec<u8>, bool>;

fn put_keys(ks: &BTreeSet<Vec<u8>>) -> Vec<u8> {
    let mut w = W::new();
    w.var(ks.len() as u64);
    for k in ks {
        w.bytes(k);
    }
    w.done()
}

pub fn get_keys(b: &[u8]) -> Result<BTreeSet<Vec<u8>>> {
    let mut r = R::new(b);
    let n = r.var()?;
    (0..n).map(|_| Ok(r.bytes()?.to_vec())).collect()
}

/// A row's value: its sign and a position.
fn put_row(positive: bool, at: u64) -> Vec<u8> {
    let mut w = W::new();
    w.byte(positive as u8).var(at);
    w.done()
}

pub fn get_row(b: &[u8]) -> Result<(bool, u64)> {
    let mut r = R::new(b);
    Ok((r.byte()? != 0, r.var()?))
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

    /// The index of where an entity has any component.
    pub fn any_id(&mut self) -> u64 {
        match self.reg.find(Kind::Presence, None, None) {
            Some(id) => id,
            None => self.new_ix(Ix {
                kind: Kind::Presence,
                comp: None,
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

    /// The indexes of `c`'s values a write keeps current: its presence, declared now, and built.
    pub fn comp_indexes(&mut self, c: &str) -> Result<Vec<Kept>> {
        let mut out = vec![Kept {
            id: self.presence_id(c),
            of: Of::Comp(c.into(), None),
            hist: true,
        }];
        if let Some(s) = self.decl(c)?.and_then(|d| d.schema) {
            for i in s.indexes {
                if !matches!(i, Index::List { .. } | Index::Order(_)) {
                    let id = self.declared_id(c, &i);
                    out.push(Kept {
                        id,
                        of: Of::Comp(c.into(), Some(i)),
                        hist: true,
                    });
                }
            }
        }
        for (id, x) in self.reg.of(c) {
            if x.kind == Kind::Built {
                out.push(Kept {
                    id,
                    of: Of::Comp(c.into(), x.index.clone()),
                    hist: false,
                });
            }
        }
        Ok(out)
    }

    /// The indexes of every entity whatever component changes: any component's presence, and the order indexes.
    pub fn entity_indexes(&mut self) -> Vec<Kept> {
        let mut out = vec![Kept {
            id: self.any_id(),
            of: Of::Any,
            hist: true,
        }];
        for (id, x) in self.reg.orders() {
            if let Some(Index::Order(o)) = &x.index {
                out.push(Kept {
                    id,
                    of: Of::Order(o.clone()),
                    hist: false,
                });
            }
        }
        out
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

    pub fn order_keys(&self, order: &[Sort], e: EntityId, x: NodeId, v: View) -> Result<Vec<Value>> {
        let mut sides = |c: &str| Ok(self.read(x, e, c, v)?.sides());
        rules::sort_keys(order, &mut sides, &|f, a| self.call(f, a))
    }

    fn any_present(&self, e: EntityId, x: NodeId, v: View) -> Result<bool> {
        for c in self.comps_of(e)? {
            if self.read(x, e, &c, v)? != Got::Absent {
                return Ok(true);
            }
        }
        Ok(false)
    }

    /// The entity's keys in `of` at `x` in `v`; none at a node not made yet.
    pub fn keyset(&self, of: &Of, e: EntityId, x: NodeId, v: View) -> Result<BTreeSet<Vec<u8>>> {
        if self.gn(x)?.made > v.at {
            return Ok(BTreeSet::new());
        }
        Ok(match of {
            Of::Comp(c, index) => {
                let vals: Vec<Value> = self.value(x, e, c, v)?.got().sides().into_iter().filter(|s| *s != Value::Nil).collect();
                if vals.is_empty() {
                    BTreeSet::new()
                } else {
                    match index {
                        None => [PRESENT.to_vec()].into(),
                        Some(i) => {
                            let mut ks: BTreeSet<Vec<u8>> = self.keys_for(i, &vals)?.into_iter().collect();
                            if let Index::Text(key) = i {
                                for v in &vals {
                                    if matches!(rules::key_of(key, v, &|f, a| self.call(f, a))?, Value::Str(_)) {
                                        ks.insert(TEXT.to_vec());
                                    }
                                }
                            }
                            ks
                        }
                    }
                }
            }
            Of::Any if self.any_present(e, x, v)? => [PRESENT.to_vec()].into(),
            Of::Any => BTreeSet::new(),
            Of::Order(o) if self.any_present(e, x, v)? => {
                let desc: Vec<bool> = o.iter().map(|s| s.desc).collect();
                [sort_key(&self.order_keys(o, e, x, v)?, &desc)].into()
            }
            Of::Order(_) => BTreeSet::new(),
        })
    }

    /// The rows the entity has at `g` in `of` in `v`: where its keys there differ from its first parent's.
    fn delta(&self, k: &Kept, e: EntityId, x: NodeId, g: &GNode, v: View) -> Result<(Delta, BTreeSet<Vec<u8>>)> {
        let declared = match &k.of {
            Of::Comp(c, Some(i)) if k.hist => self
                .decl_at(c, v.at)?
                .and_then(|d| d.schema)
                .is_some_and(|s| s.indexes.contains(i)),
            _ => true,
        };
        if g.made > v.at || !declared {
            return Ok((Delta::new(), BTreeSet::new()));
        }
        let of = &k.of;
        let mine = self.keyset(of, e, x, v)?;
        let up = match g.first() {
            Some(p) => self.keyset(of, e, p, v)?,
            None => BTreeSet::new(),
        };
        let mut d = Delta::new();
        for k in mine.difference(&up) {
            d.insert(k.clone(), true);
        }
        for k in up.difference(&mine) {
            d.insert(k.clone(), false);
        }
        Ok((d, mine))
    }

    /// The count of positive rows of `key` in index `id`.
    pub fn key_count(&self, id: u64, key: &[u8]) -> Result<u64> {
        let n = self.get_with(&keys::count(id, key), |b| b.map(super::codec::counter_of))?;
        Ok(n.transpose()?.unwrap_or(0).max(0) as u64)
    }
}

impl<K: Staging> Tx<'_, K> {
    /// Makes the row of `key` at `g` hold from `at` with `positive`, unless it does.
    fn open_row(&mut self, k: &Kept, g: &GNode, key: &[u8], e: EntityId, positive: bool, at: u64) -> Result<()> {
        let rk = keys::row(k.id, g.path, key, e, g.pdepth);
        if let Some((s, _)) = self.get_with(&rk, |b| b.map(get_row))?.transpose()? {
            if s == positive {
                return Ok(());
            }
            self.close_row(k, g, key, e, s, at)?;
        }
        self.put(rk, &put_row(positive, at));
        if positive {
            self.add(keys::count(k.id, key), 1);
        }
        Ok(())
    }

    /// Ends the row of `key` at `g` at `at`, while it holds with `positive`, keeping it closed where its index keeps
    /// history.
    fn close_row(&mut self, k: &Kept, g: &GNode, key: &[u8], e: EntityId, positive: bool, at: u64) -> Result<()> {
        let rk = keys::row(k.id, g.path, key, e, g.pdepth);
        let Some((s, from)) = self.get_with(&rk, |b| b.map(get_row))?.transpose()? else {
            return Ok(());
        };
        if s != positive {
            return Ok(());
        }
        self.del(rk);
        if k.hist && from < at {
            self.put(keys::hist(k.id, g.path, key, e, g.pdepth, from), &put_row(s, at));
        }
        if s {
            self.add(keys::count(k.id, key), -1);
        }
        Ok(())
    }

    /// What a built index counts the entity's rows at `x` as in `v`, as every store counts them: the keys of its
    /// values there where its own changes or a merge make a value no parent has.
    fn logical(&self, k: &Kept, e: EntityId, x: NodeId, v: View) -> Result<Vec<Value>> {
        let mut out: Vec<Value> = Vec::new();
        match &k.of {
            Of::Comp(c, Some(i)) => {
                for val in self.row_values_at(e, c, x, v)? {
                    for key in rules::index_keys(i, &val, &|f, a| self.call(f, a))? {
                        if !out.contains(&key) {
                            out.push(key);
                        }
                    }
                }
            }
            Of::Order(o) => {
                let mut holds = false;
                for c in self.comps_of(e)? {
                    if !self.row_values_at(e, &c, x, v)?.is_empty() {
                        holds = true;
                        break;
                    }
                }
                if holds {
                    out = self.order_keys(o, e, x, v)?;
                }
            }
            _ => {}
        }
        Ok(out)
    }

    /// Counts what the entity's rows at `x` in built index `k` changed from `old` to `new`.
    fn charge(&mut self, k: &Kept, old: &[Value], new: &[Value]) {
        if old == new {
            return;
        }
        let bytes = |ks: &[Value]| match &k.of {
            Of::Order(_) if !ks.is_empty() => rules::row_bytes(ks),
            Of::Order(_) => 0,
            _ => ks.iter().map(|x| rules::row_bytes(std::slice::from_ref(x))).sum(),
        };
        if let Some(b) = self.registry().ix.get_mut(&k.id).and_then(|i| i.built.as_mut()) {
            b.writes += 1;
            b.bytes = (b.bytes + bytes(new)).saturating_sub(bytes(old));
            self.reg_dirty.insert(k.id);
        }
    }

    /// Moves the rows at `g` from `old` to `new` at `at`.
    fn set_delta(&mut self, k: &Kept, g: &GNode, e: EntityId, old: &Delta, new: &Delta, at: u64) -> Result<()> {
        for (key, s) in old {
            if new.get(key) != Some(s) {
                self.close_row(k, g, key, e, *s, at)?;
            }
        }
        for (key, s) in new {
            if old.get(key) != Some(s) {
                self.open_row(k, g, key, e, *s, at)?;
            }
        }
        Ok(())
    }

    /// Keeps `mine` as the entity's keys at `g` from `at`, where they changed.
    fn set_ekeys(&mut self, k: &Kept, g: &GNode, e: EntityId, mine: &BTreeSet<Vec<u8>>, at: u64) -> Result<()> {
        let prefix = keys::ekeys_at(k.id, e, g.path, g.pdepth);
        let last = self.last_in(&prefix, &keys::ekeys(k.id, e, g.path, g.pdepth, at.saturating_add(1)))?;
        if let Some((lk, b)) = &last {
            if get_keys(b)? == *mine {
                return Ok(());
            }
            if !k.hist {
                self.del(lk.clone());
            }
        }
        self.put(keys::ekeys(k.id, e, g.path, g.pdepth, at), &put_keys(mine));
        Ok(())
    }

    /// Brings the entity's rows at `x` in `k` up to date as of this write's position.
    fn derive_rows(&mut self, k: &Kept, e: EntityId, x: NodeId) -> Result<()> {
        let g = (*self.gn(x)?).clone();
        let now = self.last;
        let (new, mine) = self.delta(k, e, x, &g, View::asof(now))?;
        let old = if now == 0 {
            Delta::new()
        } else {
            self.delta(k, e, x, &g, View::asof(now - 1))?.0
        };
        self.set_delta(k, &g, e, &old, &new, now)?;
        if k.of.by_entity() && self.decides_any(&k.of, e, x)? {
            self.set_ekeys(k, &g, e, &mine, now)?;
        }
        if !k.hist {
            let before = if now == 0 { vec![] } else { self.logical(k, e, x, View::asof(now - 1))? };
            let after = self.logical(k, e, x, View::asof(now))?;
            self.charge(k, &before, &after);
        }
        Ok(())
    }

    /// Whether `x` decides what `of` reads of the entity: it has a cell of the component, or of any component.
    fn decides_any(&self, of: &Of, e: EntityId, x: NodeId) -> Result<bool> {
        let v = self.now_view();
        match of {
            Of::Comp(c, _) => self.decides_at(e, c, x, v),
            _ => {
                for c in self.comps_of(e)? {
                    if self.decides_at(e, &c, x, v)? {
                        return Ok(true);
                    }
                }
                Ok(false)
            }
        }
    }

    /// Sets the rows of the entity's `c` at `x` in every index and its list, from what it holds there now; and its
    /// rows of every entity's indexes.
    pub fn derive_cell(&mut self, e: EntityId, c: &str, x: NodeId) -> Result<()> {
        for k in self.comp_indexes(c)? {
            self.derive_rows(&k, e, x)?;
        }
        let vals = self.row_values(e, c, x)?;
        self.derive_list(e, c, x, &vals)?;
        for k in self.entity_indexes() {
            self.derive_rows(&k, e, x)?;
        }
        Ok(())
    }

    /// Brings the rows of what changed up to date: at every node a change reaches, ancestors first.
    pub fn derive(&mut self, dirty: Dirty) -> Result<()> {
        let mut cells: Vec<(u32, NodeId, EntityId, Name)> = Vec::new();
        for (e, c, x) in dirty {
            let cs: Vec<Name> = match c {
                Some(c) => vec![c],
                None => self.comps_of(e)?,
            };
            for c in cs {
                for y in self.reached(e, &c, x)? {
                    cells.push((self.gn(y)?.depth, y, e, c.clone()));
                }
            }
        }
        cells.sort();
        cells.dedup();
        for (_, x, e, c) in cells {
            self.derive_cell(e, &c, x)?;
        }
        Ok(())
    }

    /// The nodes whose rows for the entity's `c` a change at `x` may change: those its cells reach, and those any
    /// other component's cells reach there, whose rows of every entity's indexes read it too; and the nodes under `x`
    /// holding its list rows.
    pub fn reached(&mut self, e: EntityId, c: &str, x: NodeId) -> Result<Vec<NodeId>> {
        let mut out: BTreeSet<NodeId> = self.reach(e, c, x)?.into_iter().collect();
        for other in self.comps_of(e)? {
            if *other != *c {
                out.extend(self.reach(e, &other, x)?);
            }
        }
        for y in self.list_row_nodes(c, e)? {
            if self.is_ancestor(x, y)? {
                out.insert(y);
            }
        }
        Ok(out.into_iter().collect())
    }

    /// Rows of history `rewrites` took away: each entity's component reads anew as of every position from the
    /// rewrite's on, and its cells' and rows' history from there is made again from what it reads.
    pub fn rederive(&mut self, rewrites: Rewrites) -> Result<()> {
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

    /// The nodes where the entity's rows of `c`, or of every entity's indexes, may be.
    fn row_holders(&self, e: EntityId, c: &str, entity_wide: bool) -> Result<Vec<NodeId>> {
        let mut out: BTreeSet<NodeId> = self.cell_nodes(e, c)?.into_iter().collect();
        if entity_wide {
            for other in self.comps_of(e)? {
                out.extend(self.cell_nodes(e, &other)?);
            }
        }
        Ok(out.into_iter().collect())
    }

    /// Makes the cells' and the rows' history of the entity's `c` again from `lo` on, from what it reads as of each
    /// position its value may change at.
    fn rederive_cell(&mut self, e: EntityId, c: &str, lo: u64) -> Result<()> {
        let mut ks: Vec<(Kept, bool)> = self.comp_indexes(c)?.into_iter().map(|k| (k, false)).collect();
        ks.extend(self.entity_indexes().into_iter().map(|k| (k, true)));
        let mut events = self.events_from(e, c, lo)?;
        events.extend(self.cell_times(e, c, lo)?);
        if ks.iter().any(|k| k.1) {
            for other in self.comps_of(e)? {
                events.extend(self.events_from(e, &other, lo)?);
                events.extend(self.cell_times(e, &other, lo)?);
            }
        }
        events.sort();
        events.dedup();
        let now = self.last;
        let base = |t: u64| if t == 0 { None } else { Some(View::asof(t - 1)) };
        let mut groups: BTreeSet<(usize, NodeId, Vec<u8>)> = BTreeSet::new();
        for (i, (k, wide)) in ks.iter().enumerate() {
            for y in self.row_holders(e, c, *wide)? {
                let g = (*self.gn(y)?).clone();
                let mut times: Vec<View> = events.iter().filter(|t| **t <= now).map(|t| View::asof(*t)).collect();
                times.extend(base(lo));
                for v in times {
                    for key in self.delta(k, e, y, &g, v)?.0.into_keys() {
                        groups.insert((i, y, key));
                    }
                }
            }
        }
        for (i, y, key) in &groups {
            let g = (*self.gn(*y)?).clone();
            self.truncate_rows(&ks[*i].0, &g, key, e, lo)?;
        }
        for (k, _) in &ks {
            if k.of.by_entity() {
                for y in self.row_holders(e, c, true)? {
                    let g = (*self.gn(y)?).clone();
                    self.truncate_ekeys(k, &g, e, lo)?;
                }
            }
        }
        let mut held: Vec<Vec<NodeId>> = Vec::new();
        for (_, wide) in &ks {
            held.push(self.row_holders(e, c, *wide)?);
        }
        let mut counted: Vec<(usize, NodeId, Vec<Value>)> = Vec::new();
        for (i, (k, wide)) in ks.iter().enumerate() {
            if !k.hist {
                for y in self.row_holders(e, c, *wide)? {
                    counted.push((i, y, self.logical(k, e, y, self.now_view())?));
                }
            }
        }
        self.recompose_history(e, c, lo)?;
        let mut events = self.events_from(e, c, lo)?;
        events.extend(self.cell_times(e, c, lo)?);
        if ks.iter().any(|k| k.1) {
            for other in self.comps_of(e)? {
                events.extend(self.events_from(e, &other, lo)?);
                events.extend(self.cell_times(e, &other, lo)?);
            }
        }
        events.sort();
        events.dedup();
        for (i, (k, wide)) in ks.iter().enumerate() {
            let mut ys: BTreeSet<NodeId> = self.row_holders(e, c, *wide)?.into_iter().collect();
            ys.extend(held[i].iter().copied());
            for y in ys {
                if !self.exists(y)? {
                    continue;
                }
                let g = (*self.gn(y)?).clone();
                let mut state = match base(lo) {
                    Some(v) if k.hist => self.delta(k, e, y, &g, v)?.0,
                    _ => Delta::new(),
                };
                if !k.hist {
                    let v = self.now_view();
                    let (new, mine) = self.delta(k, e, y, &g, v)?;
                    let old: Delta = self.open_rows_of(k, &g, e, &groups, &ks)?;
                    self.set_delta(k, &g, e, &old, &new, now)?;
                    if k.of.by_entity() && self.decides_any(&k.of, e, y)? {
                        self.set_ekeys(k, &g, e, &mine, now)?;
                    }
                    continue;
                }
                for &t in events.iter().filter(|t| **t <= now) {
                    let (d, mine) = self.delta(k, e, y, &g, View::asof(t))?;
                    self.set_delta(k, &g, e, &state, &d, t)?;
                    if k.of.by_entity() && self.decides_any(&k.of, e, y)? {
                        self.set_ekeys(k, &g, e, &mine, t)?;
                    }
                    state = d;
                }
            }
        }
        for (i, y, before) in counted {
            let k = ks[i].0.clone();
            let after = if self.exists(y)? { self.logical(&k, e, y, self.now_view())? } else { vec![] };
            self.charge(&k, &before, &after);
        }
        self.check_from(e, lo)
    }

    /// The rows that hold now at `g` in `k` among `groups`.
    fn open_rows_of(
        &self,
        k: &Kept,
        g: &GNode,
        e: EntityId,
        groups: &BTreeSet<(usize, NodeId, Vec<u8>)>,
        ks: &[(Kept, bool)],
    ) -> Result<Delta> {
        let mut out = Delta::new();
        for (i, _, key) in groups {
            if ks[*i].0.id != k.id {
                continue;
            }
            let rk = keys::row(k.id, g.path, key, e, g.pdepth);
            if let Some((s, _)) = self.get_with(&rk, |b| b.map(get_row))?.transpose()? {
                out.insert(key.clone(), s);
            }
        }
        Ok(out)
    }

    /// Takes away the history of the row of `key` at `g` from `lo` on: a row it held from there goes, and the one it
    /// held just before holds again.
    fn truncate_rows(&mut self, k: &Kept, g: &GNode, key: &[u8], e: EntityId, lo: u64) -> Result<()> {
        if !k.hist {
            return Ok(());
        }
        let rk = keys::row(k.id, g.path, key, e, g.pdepth);
        let cur = self.get_with(&rk, |b| b.map(get_row))?.transpose()?;
        if let Some((s, from)) = cur
            && from >= lo
        {
            self.del(rk.clone());
            if s {
                self.add(keys::count(k.id, key), -1);
            }
        }
        let prefix = keys::hist_group(k.id, g.path, key, e, g.pdepth);
        let mut closed = Vec::new();
        self.visit(&prefix, &prefix_end(&prefix), false, |hk, b| {
            closed.push((hk.to_vec(), b.to_vec()));
            true
        })?;
        for (hk, b) in closed {
            let from = u64_of(&hk[hk.len() - 8..])?;
            let (s, to) = get_row(&b)?;
            if from >= lo {
                self.del(hk);
            } else if to >= lo {
                self.del(hk);
                self.put(rk.clone(), &put_row(s, from));
                if s {
                    self.add(keys::count(k.id, key), 1);
                }
            }
        }
        Ok(())
    }

    fn truncate_ekeys(&mut self, k: &Kept, g: &GNode, e: EntityId, lo: u64) -> Result<()> {
        let start = keys::ekeys(k.id, e, g.path, g.pdepth, lo);
        let end = prefix_end(&keys::ekeys_at(k.id, e, g.path, g.pdepth));
        let mut gone = Vec::new();
        self.visit(&start, &end, false, |ek, _| {
            gone.push(ek.to_vec());
            true
        })?;
        for ek in gone {
            self.del(ek);
        }
        Ok(())
    }

    /// Takes away every row and key the entity has at `x`, a node going from the graph.
    pub fn forget_rows_at(&mut self, e: EntityId, x: NodeId) -> Result<()> {
        let g = (*self.gn(x)?).clone();
        let mut ks: Vec<Kept> = self.entity_indexes();
        for c in self.comps_of(e)? {
            ks.extend(self.comp_indexes(&c)?);
        }
        let mut times = Vec::new();
        for c in self.comps_of(e)? {
            times.extend(self.events_from(e, &c, 0)?);
            times.extend(self.cell_times(e, &c, 0)?);
        }
        times.sort();
        times.dedup();
        for k in &ks {
            let mut found = BTreeSet::new();
            for t in &times {
                found.extend(self.delta(k, e, x, &g, View::asof(*t))?.0.into_keys());
            }
            for key in found {
                let rk = keys::row(k.id, g.path, &key, e, g.pdepth);
                if let Some((s, _)) = self.get_with(&rk, |b| b.map(get_row))?.transpose()? {
                    self.del(rk);
                    if s {
                        self.add(keys::count(k.id, &key), -1);
                    }
                }
                self.del_prefix(&keys::hist_group(k.id, g.path, &key, e, g.pdepth))?;
            }
            self.del_prefix(&keys::ekeys_at(k.id, e, g.path, g.pdepth))?;
        }
        Ok(())
    }

    /// Every (node, entity) holding cells of `c`.
    pub fn cells_of(&mut self, c: &str) -> Result<Vec<(NodeId, EntityId)>> {
        let prefix = keys::compes(c);
        let ents: Vec<EntityId> = self
            .all(&prefix)?
            .into_iter()
            .map(|(k, _)| u64_of(&k[k.len() - 8..]).map(EntityId))
            .collect::<Result<_>>()?;
        let mut out = Vec::new();
        for e in ents {
            let mut ns: BTreeSet<NodeId> = self.cell_nodes(e, c)?.into_iter().collect();
            ns.extend(self.list_row_nodes(c, e)?);
            out.extend(ns.into_iter().map(|x| (x, e)));
        }
        out.sort();
        Ok(out)
    }

    /// Reads one entity's rows, at every node deciding them, into the built index `id`.
    pub fn read_into(&mut self, id: u64, e: EntityId) -> Result<()> {
        let ix = self.reg.ix[&id].clone();
        let (of, c) = match (&ix.comp, ix.index.clone()) {
            (None, Some(Index::Order(o))) => (Of::Order(o), None),
            (Some(c), i) => (Of::Comp(c.clone(), i), Some(c.clone())),
            _ => return Err(corrupt("a built index of no component")),
        };
        let k = Kept { id, of, hist: false };
        let nodes = match &c {
            Some(c) => self.row_holders(e, c, false)?,
            None => {
                let mut ns = BTreeSet::new();
                for c in self.comps_of(e)? {
                    ns.extend(self.cell_nodes(e, &c)?);
                }
                ns.into_iter().collect()
            }
        };
        let now = self.last;
        for x in nodes {
            let g = (*self.gn(x)?).clone();
            let (new, mine) = self.delta(&k, e, x, &g, self.now_view())?;
            self.set_delta(&k, &g, e, &Delta::new(), &new, now)?;
            if k.of.by_entity() {
                self.set_ekeys(&k, &g, e, &mine, now)?;
            }
            let after = self.logical(&k, e, x, self.now_view())?;
            self.charge(&k, &[], &after);
        }
        Ok(())
    }

    /// Takes a declaration's change of `c`'s schema into the registry: the indexes it declares get entries, and the
    /// built ones it declares go. Each entity's rows are made again by [`Tx::rebuild_entity`].
    pub fn reindex(&mut self, c: &str) -> Result<()> {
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
    pub fn rebuild_entity(&mut self, c: &str, r: &super::state::Rebuild, e: EntityId) -> Result<()> {
        if !self.has(&keys::compe(c, e))? {
            return Ok(());
        }
        self.rederive(vec![(e, Some(c.into()), r.from)])
    }

    /// Takes a built index out of the registry; its rows are swept in bounded steps.
    pub fn drop_ix(&mut self, id: u64) {
        self.registry().ix.remove(&id);
        self.reg_dirty.insert(id);
        self.put(keys::dropped(id), &[]);
    }

    pub fn built_state(&self, id: u64) -> Option<&BuiltState> {
        self.reg.ix.get(&id)?.built.as_ref()
    }
}
