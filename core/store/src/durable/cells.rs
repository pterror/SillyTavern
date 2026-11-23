//! Changes and the values they make. Each change keeps its results (each from the position it was computed at) and
//! its toggles (when it was live); what a position did is its record in the log.
//!
//! A node that decides an entity's component (its own changes to it or deletes of the entity, or a merge whose sides
//! changed it) keeps the composed value, a version from each position it changed at, keyed by the node's path and
//! depth: `V | entity | component | path | depth | from`. The value at any node is the nearest deciding node's on its
//! first-parent ancestry, one reverse seek per path the ancestry crosses; a merge decides what its sides changed, so
//! no read goes past one. A change recomposes the nodes it reaches, ancestors first: the deciding nodes under it on
//! first-parent chains, and the merges it is beside with what is under them.

use std::collections::BTreeSet;

use st_core_value::tree::Id;

use super::codec::{Dec, Enc, R, Sink, W, corrupt, prefix_end, u64_of};
use super::content::Tree;
use super::disk::{Keys, Staging};
use super::graph::Seg;
use super::keys;
use super::tx::{Holder, Tx};
use crate::interface::*;
use crate::rules::{self, Facts, Merged};

/// Which changes a read sees: those before `upto`, live and with their results as of `at`.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct View {
    pub upto: u64,
    pub at: u64,
}

impl View {
    pub fn asof(p: u64) -> View {
        View { upto: p + 1, at: p }
    }
}

#[derive(Clone, Debug, PartialEq)]
pub enum How {
    /// A function's result, written at the change's path; its function is in its record, its argument is the value
    /// node `arg`, kept in the keyspace while the change is.
    Func { arg: Id },
    Fixed,
    Delete,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Rec {
    pub node: NodeId,
    pub entity: EntityId,
    /// `None` for an entity's delete.
    pub comp: Option<Name>,
    /// Where in the component it writes; empty for the whole of it (and for a delete).
    pub path: Path,
    pub how: How,
    pub expires: Option<Time>,
    /// (from position, value, schema version it was computed under).
    pub results: Vec<(u64, Tree, u32)>,
    /// (from position, live).
    pub toggles: Vec<(u64, bool)>,
}

#[derive(Clone, Debug, PartialEq)]
pub enum Ent {
    Rec {
        entity: EntityId,
        comp: Option<Name>,
        node: NodeId,
    },
    Revert {
        target: u64,
        toggles: Vec<(u64, bool)>,
    },
    Node {
        id: NodeId,
        parents: Vec<NodeId>,
    },
    Declare(Name),
    Squash {
        node: NodeId,
        entity: EntityId,
        comp: Name,
    },
    Expired {
        node: NodeId,
        entity: EntityId,
        comp: Name,
    },
    Reset,
}

pub fn live(pos: u64, toggles: &[(u64, bool)], at: u64) -> bool {
    pos <= at && toggles.iter().rev().find(|t| t.0 <= at).is_none_or(|t| t.1)
}

impl Rec {
    pub fn result_at(&self, at: u64) -> Option<(&Tree, u32)> {
        self.results.iter().rev().find(|r| r.0 <= at).map(|r| (&r.1, r.2))
    }

    fn decode(b: &[u8]) -> Dec<Rec> {
        let mut r = R::new(b);
        let node = NodeId(r.var()?);
        let entity = EntityId(r.var()?);
        let comp = match r.byte()? {
            0 => None,
            _ => Some(r.name()?),
        };
        let path = r.path()?;
        let how = match r.byte()? {
            0 => {
                let arg: Id = r.b.get(r.at..r.at + 32).ok_or_else(|| corrupt("an argument's id"))?.try_into().unwrap();
                r.at += 32;
                How::Func { arg }
            }
            1 => How::Fixed,
            2 => How::Delete,
            _ => return Err(corrupt("a change's kind")),
        };
        let expires = r.opt()?.map(Time);
        let n = r.var()?;
        let mut results = Vec::new();
        for _ in 0..n {
            let p = r.var()?;
            let ver = r.var()? as u32;
            results.push((p, Tree::stored(r.bytes()?), ver));
        }
        Ok(Rec {
            node,
            entity,
            comp,
            path,
            how,
            expires,
            results,
            toggles: get_toggles(&mut r)?,
        })
    }

    pub fn decode_stored(b: &[u8]) -> Dec<Rec> {
        Rec::decode(b)
    }

    /// Its results.
    pub fn trees(&self) -> impl Iterator<Item = &Tree> {
        self.results.iter().map(|r| &r.1)
    }

    /// Its argument's node.
    pub fn arg(&self) -> Option<&Id> {
        match &self.how {
            How::Func { arg } => Some(arg),
            _ => None,
        }
    }

    fn whole(&self) -> bool {
        self.path.is_empty()
    }
}

impl Enc for Rec {
    fn enc<S: Sink>(&self, w: &mut W<S>) {
        w.var(self.node.0).var(self.entity.0);
        match &self.comp {
            None => w.byte(0),
            Some(c) => w.byte(1).name(c),
        };
        w.path(&self.path);
        match &self.how {
            How::Func { arg } => {
                w.byte(0).raw(arg);
            }
            How::Fixed => {
                w.byte(1);
            }
            How::Delete => {
                w.byte(2);
            }
        }
        w.opt(self.expires.map(|t| t.0));
        w.var(self.results.len() as u64);
        for (p, v, ver) in &self.results {
            w.var(*p).var(u64::from(*ver)).bytes(&v.enc);
        }
        put_toggles(w, &self.toggles);
    }
}

fn put_toggles<S: Sink>(w: &mut W<S>, t: &[(u64, bool)]) {
    w.var(t.len() as u64);
    for (p, l) in t {
        w.var(*p).byte(*l as u8);
    }
}

fn get_toggles(r: &mut R) -> Dec<Vec<(u64, bool)>> {
    let n = r.var()?;
    (0..n).map(|_| Ok((r.var()?, r.byte()? != 0))).collect()
}

/// A composed value as a node keeps it: the agreed value and the parts merged sides disagree on, as trees, and the
/// position of the declaration whose schema reader shaped it.
#[derive(Clone, Debug, PartialEq)]
pub struct Cell {
    pub value: Tree,
    pub conflicts: Vec<(Path, Vec<Tree>)>,
    pub shaped: u64,
}

impl Cell {
    fn decode(b: &[u8]) -> Dec<Cell> {
        let mut r = R::new(b);
        let value = Tree::stored(r.bytes()?);
        let n = r.var()?;
        let mut conflicts = Vec::new();
        for _ in 0..n {
            let p = r.path()?;
            let k = r.var()?;
            conflicts.push((p, (0..k).map(|_| Ok(Tree::stored(r.bytes()?))).collect::<Dec<_>>()?));
        }
        Ok(Cell {
            value,
            conflicts,
            shaped: r.var()?,
        })
    }

    pub fn decode_stored(b: &[u8]) -> Dec<Cell> {
        Cell::decode(b)
    }

    pub fn trees(&self) -> impl Iterator<Item = &Tree> {
        std::iter::once(&self.value).chain(self.conflicts.iter().flat_map(|c| c.1.iter()))
    }
}

impl Enc for Cell {
    fn enc<S: Sink>(&self, w: &mut W<S>) {
        w.bytes(&self.value.enc).var(self.conflicts.len() as u64);
        for (p, sides) in &self.conflicts {
            w.path(p).var(sides.len() as u64);
            for s in sides {
                w.bytes(&s.enc);
            }
        }
        w.var(self.shaped);
    }
}

/// What one step changed: (entity, component or every one, node).
pub type Dirty = Vec<(EntityId, Option<Name>, NodeId)>;

/// What a step took away from history: the entity's component (or every one) before this position reads anew.
pub type Rewrites = Vec<(EntityId, Option<Name>, u64)>;

/// The change a component keeping only its current value keeps at a node, with the whole value it fixes, and
/// the changes it drops.
pub type CurrentPlan = (Option<(u64, Value)>, BTreeSet<u64>);

fn pos_of(k: &[u8]) -> Dec<u64> {
    u64_of(&k[k.len() - 8..])
}

/// The path and depth at the end of a key: `.. | path | depth`.
fn place_of(k: &[u8]) -> Dec<(u64, u32)> {
    let n = k.len();
    Ok((u64_of(&k[n - 16..n - 8])?, u64_of(&k[n - 8..])? as u32))
}

impl<K: Keys> Tx<'_, K> {
    /// What the position `pos` did, from its record, while history keeps it.
    pub fn ent(&self, pos: u64) -> Result<Option<Ent>> {
        if self.has(&keys::chg(pos))? {
            let r = self.must_rec(pos)?;
            return Ok(Some(Ent::Rec {
                entity: r.entity,
                comp: r.comp,
                node: r.node,
            }));
        }
        let Some(rec) = self.record_at(pos)? else {
            return Ok(None);
        };
        self.ent_of(pos, &super::ops::read_at(&rec)?)
    }

    /// What the position `pos`, whose record holds `at`, did, while history keeps it.
    pub fn ent_of(&self, pos: u64, at: &super::ops::At) -> Result<Option<Ent>> {
        use super::ops::At;
        Ok(match at {
            At::Change(node, Change::Write { entity, component, .. }) => self.has(&keys::chg(pos))?.then(|| Ent::Rec {
                entity: *entity,
                comp: Some(component.clone()),
                node: *node,
            }),
            At::Change(node, Change::Delete { entity }) => self.has(&keys::chg(pos))?.then_some(Ent::Rec {
                entity: *entity,
                comp: None,
                node: *node,
            }),
            At::Change(_, Change::Revert { position }) => self.revert_toggles(position.0, pos)?.map(|toggles| Ent::Revert {
                target: position.0,
                toggles,
            }),
            At::Expired { node, entity, comp } => self.has(&keys::epos(*entity, pos))?.then(|| Ent::Expired {
                node: *node,
                entity: *entity,
                comp: comp.clone(),
            }),
            At::Op(super::ops::Op::Squash { node, entity, c, .. }, _) => self.has(&keys::epos(*entity, pos))?.then(|| Ent::Squash {
                node: *node,
                entity: *entity,
                comp: c.clone(),
            }),
            At::Op(super::ops::Op::Node { parents }, meta) => {
                let id = NodeId(meta.next_node);
                self.exists(id)?.then(|| Ent::Node {
                    id,
                    parents: parents.clone(),
                })
            }
            At::Op(super::ops::Op::Declare { c, .. }, _) => Some(Ent::Declare(c.clone())),
            At::Op(super::ops::Op::Purge { .. }, _) => Some(Ent::Reset),
            At::Op(..) | At::Nothing => None,
        })
    }

    /// The toggles of the revert at `r` of the entry at `target`; `None` when history keeps no such revert.
    pub fn revert_toggles(&self, target: u64, r: u64) -> Result<Option<Vec<(u64, bool)>>> {
        self.get_with(&keys::rev(target, r), |b| b.map(|b| get_toggles(&mut R::new(b))).transpose())?
    }

    pub fn rec(&self, pos: u64) -> Result<Option<Rec>> {
        self.get_with(&keys::chg(pos), |b| b.map(Rec::decode).transpose())?
    }

    pub fn must_rec(&self, pos: u64) -> Result<Rec> {
        self.rec(pos)?
            .ok_or_else(|| corrupt("a change history names is missing"))
    }

    /// The function, field and argument of the change at `pos`, from its record.
    pub fn write_at(&self, pos: u64) -> Result<(Func, Path, Value)> {
        let rec = self.part_at(pos)?.ok_or_else(|| corrupt("a change's record is missing"))?;
        super::ops::write_of(self, &rec)?.ok_or_else(|| corrupt("a change's record holds no write"))
    }

    /// The function and field of the change at `pos`, from its record.
    pub fn func_of(&self, pos: u64) -> Result<(Func, Path)> {
        let rec = self.record_at(pos)?.ok_or_else(|| corrupt("a change's record is missing"))?;
        match super::ops::read_at(&rec)? {
            super::ops::At::Change(_, Change::Write { func, field, .. }) => Ok((func, field)),
            _ => Err(corrupt("a change's record holds no write")),
        }
    }

    /// Writes a change's entry over `old`, keeping the counts of what each keeps right.
    pub fn put_rec(&mut self, pos: u64, r: &Rec, old: Option<&Rec>) -> Result<()>
    where
        K: Staging,
    {
        let gone: Vec<&Tree> = old.map_or(vec![], |o| o.trees().collect());
        let now: Vec<&Tree> = r.trees().collect();
        self.recount(&now, &gone)?;
        if let Some(a) = old.and_then(Rec::arg)
            && r.arg() != Some(a)
        {
            self.unlink_node(*a)?;
        }
        self.put_enc(keys::chg(pos), r);
        Ok(())
    }

    /// Links the trees `now` names and `gone` doesn't, and unlinks the reverse, with the blobs and holds their
    /// roots name.
    fn recount(&mut self, now: &[&Tree], gone: &[&Tree]) -> Result<()>
    where
        K: Staging,
    {
        let mut gone: Vec<&Tree> = gone.to_vec();
        let mut add: Vec<&Tree> = Vec::new();
        for t in now {
            match gone.iter().position(|g| *g == *t) {
                Some(i) => {
                    gone.swap_remove(i);
                }
                None => add.push(t),
            }
        }
        for t in add {
            self.link_tree(t)?;
            let mut ks = Vec::new();
            t.kept(&mut |k| ks.push(k));
            for k in ks {
                self.keep_count(k, 1)?;
            }
        }
        for t in gone {
            let mut ks = Vec::new();
            t.kept(&mut |k| ks.push(k));
            for k in ks {
                self.keep_count(k, -1)?;
            }
            self.unlink_tree(t)?;
        }
        Ok(())
    }

    /// The change at the bottom of a chain of reverts.
    pub fn bottom(&self, mut p: u64) -> Result<Option<u64>> {
        loop {
            match self.ent(p)? {
                Some(Ent::Rec { .. }) => return Ok(Some(p)),
                Some(Ent::Revert { target, .. }) => p = target,
                _ => return Ok(None),
            }
        }
    }

    pub fn ent_live(&self, p: u64, at: u64) -> Result<bool> {
        Ok(match self.ent(p)? {
            Some(Ent::Rec { .. }) => {
                let r = self.must_rec(p)?;
                live(p, &r.toggles, at)
            }
            Some(Ent::Revert { toggles, .. }) => live(p, &toggles, at),
            _ => false,
        })
    }

    // ---------------------------------------------------------------- declarations

    pub fn decl_at(&self, c: &str, at: u64) -> Result<Option<Decl>> {
        Ok(self.decls(c).iter().rev().find(|d| d.0 <= at).map(|d| d.1.clone()))
    }

    pub fn decl(&self, c: &str) -> Result<Option<Decl>> {
        self.decl_at(c, u64::MAX)
    }

    pub fn retention(&self, c: &str) -> Result<Retention> {
        Ok(self.decls(c).last().map_or(Retention::Full, |d| d.1.retention))
    }

    pub fn version_at(&self, c: &str, at: u64) -> Result<u32> {
        let decls = self.decls(c);
        let d = decls.iter().rev().find(|d| d.0 <= at);
        Ok(d.and_then(|d| d.1.schema.as_ref()).map_or(0, |s| s.version))
    }

    /// A stored value in the shape of the schema in force at `at`.
    pub fn shape(&self, c: &str, v: &Value, version: u32, at: u64) -> Result<Value> {
        let decls = self.decls(c);
        match decls.iter().rev().find(|d| d.0 <= at).and_then(|d| d.1.schema.as_ref()) {
            Some(s) if version < s.version && *v != Value::Nil => match &s.reads {
                Some(f) => self.call(f, &[v.clone(), Value::Num(f64::from(version))]),
                None => Ok(v.clone()),
            },
            _ => Ok(v.clone()),
        }
    }

    /// The position from which the schema shaping `c`'s values as of `at` has been in force: the first of the
    /// declarations up to `at` with its version and reader.
    pub fn shaper(&self, c: &str, at: u64) -> u64 {
        let decls = self.decls(c);
        let shape = |d: &Decl| d.schema.as_ref().map(|s| (s.version, s.reads.clone()));
        let upto: Vec<&(u64, Decl)> = decls.iter().filter(|d| d.0 <= at).collect();
        let Some(last) = upto.last() else { return 0 };
        let now = shape(&last.1);
        let mut from = last.0;
        for d in upto.iter().rev() {
            if shape(&d.1) != now {
                break;
            }
            from = d.0;
        }
        if now.is_none() { 0 } else { from }
    }

    // ---------------------------------------------------------------- reading

    /// The components the entity has ever had a change to.
    pub fn comps_of(&self, e: EntityId) -> Result<Vec<Name>> {
        let prefix = keys::ecomps(e);
        let mut out = Vec::new();
        let mut bad = None;
        self.visit(&prefix, &prefix_end(&prefix), false, |k, _| {
            let mut at = prefix.len();
            match super::codec::get_esc(k, &mut at).and_then(|b| {
                String::from_utf8(b).map_err(|_| corrupt("a component's name"))
            }) {
                Ok(n) => out.push(Name::from(n)),
                Err(e) => bad = Some(e),
            }
            bad.is_none()
        })?;
        bad.map_or(Ok(out), Err)
    }

    /// Whether no change has ever been made to `e`.
    pub fn fresh(&self, e: EntityId) -> Result<bool> {
        Ok(!self.has(&keys::ent(e))?)
    }

    /// The version of the entity's `c` deciding at the node at `depth` on path `p` as of `at`, with its position.
    fn version_in(&self, e: EntityId, c: &str, p: u64, depth: u32, at: u64) -> Result<Option<(u64, Cell)>> {
        let found = self.last_in(&keys::cv_at(e, c, p, depth), &keys::cv(e, c, p, depth, at.saturating_add(1)))?;
        found.map(|(k, v)| Ok((pos_of(&k)?, Cell::decode(&v)?))).transpose()
    }

    /// The nearest node at or above the cut of `seg` deciding the entity's `c`, with its version as of `at`.
    fn cell_in(&self, e: EntityId, c: &str, seg: Seg, at: u64) -> Result<Option<(u32, Cell)>> {
        let lo = keys::cv_path(e, c, seg.path);
        let mut depth = seg.cut;
        loop {
            let hi = keys::cv(e, c, seg.path, depth, at.saturating_add(1));
            let Some((k, v)) = self.last_in(&lo, &hi)? else { return Ok(None) };
            let n = k.len();
            let d = u64_of(&k[n - 16..n - 8])? as u32;
            if pos_of(&k)? <= at {
                return Ok(Some((d, Cell::decode(&v)?)));
            }
            depth = d;
        }
    }

    /// The cell deciding the entity's `c` at `n` as of `at`: the nearest on its first-parent ancestry.
    pub fn cell_at(&self, e: EntityId, c: &str, n: NodeId, at: u64) -> Result<Option<Cell>> {
        for s in self.segments(n)? {
            if let Some((_, cell)) = self.cell_in(e, c, s?, at)? {
                return Ok(Some(cell));
            }
        }
        Ok(None)
    }

    /// The cell at `x` itself, as of `at`.
    fn cell_exact(&self, e: EntityId, c: &str, x: NodeId, at: u64) -> Result<Option<Cell>> {
        let g = self.gn(x)?;
        Ok(self.version_in(e, c, g.path, g.pdepth, at)?.map(|v| v.1))
    }

    fn cell_value(&self, cell: &Cell) -> Result<Merged> {
        let mut conflicts = Vec::with_capacity(cell.conflicts.len());
        for (p, sides) in &cell.conflicts {
            conflicts.push((p.clone(), sides.iter().map(|t| self.load(t)).collect::<Result<_>>()?));
        }
        Ok(Merged {
            value: self.load(&cell.value)?,
            conflicts,
        })
    }

    /// The entity's `c` at `n`: what its parents give (merged at a merge), with the node's own changes written over
    /// it in order, each at its path.
    pub fn value(&self, n: NodeId, e: EntityId, c: &str, v: View) -> Result<Merged> {
        if let Some(m) = self.read_again(n, e, c, v) {
            return Ok(m);
        }
        let m = if v.upto <= v.at && self.own_since(e, c, n, v.upto)? || v.upto < v.at {
            self.compose_raw(n, e, c, v)?
        } else {
            match self.cell_at(e, c, n, v.at)? {
                None => Merged::absent(),
                Some(cell) if cell.shaped == self.shaper(c, v.at) => self.cell_value(&cell)?,
                Some(_) => self.compose_raw(n, e, c, View::asof(v.at))?,
            }
        };
        self.read_now(n, e, c, v, &m);
        Ok(m)
    }

    /// Whether the node has changes of the entity's `c`, or deletes of it, from `from` on.
    fn own_since(&self, e: EntityId, c: &str, n: NodeId, from: u64) -> Result<bool> {
        let g = self.gn(n)?;
        for comp in [Some(c), None] {
            let start = keys::own(e, comp, g.path, g.pdepth, from);
            let end = prefix_end(&keys::own_at(e, comp, g.path, g.pdepth));
            if self.first_in(&start, &end)?.is_some() {
                return Ok(true);
            }
        }
        Ok(false)
    }

    /// The positions of the node's changes of the entity's `c` (its deletes, for none), in order.
    fn own_positions(&self, e: EntityId, c: Option<&str>, x: NodeId) -> Result<Vec<u64>> {
        let g = self.gn(x)?;
        let prefix = keys::own_at(e, c, g.path, g.pdepth);
        let mut out = Vec::new();
        let mut bad = None;
        self.visit(&prefix, &prefix_end(&prefix), false, |k, _| {
            match pos_of(k) {
                Ok(p) => out.push(p),
                Err(e) => bad = Some(e),
            }
            bad.is_none()
        })?;
        bad.map_or(Ok(out), Err)
    }

    /// The writes to the entity's `c` at `x`, in order.
    pub fn writes_at(&self, e: EntityId, c: &str, x: NodeId) -> Result<Vec<(u64, Rec)>> {
        self.own_positions(e, Some(c), x)?
            .into_iter()
            .map(|p| Ok((p, self.must_rec(p)?)))
            .collect()
    }

    pub fn dels_at(&self, e: EntityId, x: NodeId) -> Result<Vec<(u64, Rec)>> {
        self.own_positions(e, None, x)?
            .into_iter()
            .map(|p| Ok((p, self.must_rec(p)?)))
            .collect()
    }

    /// The live changes at `x` to the entity's `c` (its writes and its deletes) in `v`, in position order.
    pub fn own_all(&self, e: EntityId, c: &str, x: NodeId, v: View) -> Result<Vec<(u64, Rec)>> {
        let mut out: Vec<(u64, Rec)> = self.writes_at(e, c, x)?;
        out.extend(self.dels_at(e, x)?);
        out.retain(|(p, r)| *p < v.upto && live(*p, &r.toggles, v.at));
        out.sort_by_key(|x| x.0);
        Ok(out)
    }

    /// The live changes at `x` that decide its own part of the value in `v`: from the last that writes the whole
    /// value (or deletes) on, in position order. Read newest first, so a long history at one node costs what its last
    /// whole write left.
    fn own_tail(&self, e: EntityId, c: &str, x: NodeId, v: View) -> Result<Vec<(u64, Rec)>> {
        let g = self.gn(x)?;
        let mut dels: Vec<(u64, Rec)> = self.dels_at(e, x)?;
        dels.retain(|(p, r)| *p < v.upto && live(*p, &r.toggles, v.at));
        let mut dels = dels.into_iter().rev().peekable();
        let mut out: Vec<(u64, Rec)> = Vec::new();
        let mut deleted = false;
        let mut ps = Vec::new();
        let mut bad = None;
        let start = keys::own_at(e, Some(c), g.path, g.pdepth);
        let end = keys::own(e, Some(c), g.path, g.pdepth, v.upto);
        let mut at_end = end.clone();
        loop {
            ps.clear();
            self.visit(&start, &at_end, true, |k, _| {
                match pos_of(k) {
                    Ok(p) => ps.push(p),
                    Err(e) => bad = Some(e),
                }
                false
            })?;
            if let Some(e) = bad {
                return Err(e);
            }
            let Some(&p) = ps.first() else { break };
            if dels.peek().is_some_and(|d| d.0 > p) {
                deleted = true;
                break;
            }
            let r = self.must_rec(p)?;
            at_end = keys::own(e, Some(c), g.path, g.pdepth, p);
            if !live(p, &r.toggles, v.at) {
                continue;
            }
            let whole = r.whole();
            out.push((p, r));
            if whole {
                break;
            }
        }
        let whole = out.last().is_some_and(|o| o.1.whole());
        if deleted || !whole {
            out.extend(dels.next());
        }
        out.reverse();
        Ok(out)
    }

    /// The value at `n` in `v`: what its parents give, read from their cells, with its own changes written over it.
    fn compose(&self, n: NodeId, e: EntityId, c: &str, v: View) -> Result<Merged> {
        let tail = self.own_tail(e, c, n, v)?;
        let decided = tail.first().is_some_and(|t| t.1.whole() || t.1.how == How::Delete);
        let mut out = if decided {
            Merged::absent()
        } else {
            self.parents_value(n, e, c, v, false)?
        };
        let at = v.at;
        for (_, r) in &tail {
            match r.how {
                How::Delete => out = Merged::absent(),
                _ => {
                    let (val, ver) = r.result_at(at).ok_or_else(|| corrupt("a live change has no result"))?;
                    let shaped = self.shape(c, &self.load(val)?, ver, at)?;
                    out.set(&r.path, rules::field(&shaped, &r.path).clone());
                }
            }
        }
        Ok(out)
    }

    /// What `n`'s parents give it as of `at`: its first parent's value, or at a merge each parent's merged by what
    /// each side changed.
    fn parents_value(&self, n: NodeId, e: EntityId, c: &str, v: View, raw: bool) -> Result<Merged> {
        let g = self.gn(n)?;
        let parent = |p: NodeId| -> Result<Merged> {
            if raw {
                self.compose_raw(p, e, c, v)
            } else {
                self.value(p, e, c, View::asof(v.at))
            }
        };
        match g.parents.len() {
            0 => Ok(Merged::absent()),
            1 => parent(g.parents[0]),
            _ => {
                let mut vals = Vec::new();
                for p in &g.parents {
                    vals.push(parent(*p)?);
                }
                let touched = self.touched(n, e, c, v)?;
                Ok(rules::merge(&vals, &touched))
            }
        }
    }

    /// For each parent of merge `m`, the paths its side changed of the entity's `c` in `v`.
    fn touched(&self, m: NodeId, e: EntityId, c: &str, v: View) -> Result<Vec<Vec<Path>>> {
        let parents = self.parents_of(m)?;
        let mut touched = vec![Vec::new(); parents.len()];
        for s in self.sides(m)? {
            for comp in [Some(c), None] {
                let start = keys::own_at(e, comp, s.path, s.from);
                let end = prefix_end(&keys::own_at(e, comp, s.path, s.to));
                let mut found: Vec<(u32, u64)> = Vec::new();
                let mut bad = None;
                self.visit(&start, &end, false, |k, _| {
                    let n = k.len();
                    match (u64_of(&k[n - 16..n - 8]), pos_of(k)) {
                        (Ok(d), Ok(p)) => found.push((d as u32, p)),
                        (Err(e), _) | (_, Err(e)) => bad = Some(e),
                    }
                    bad.is_none()
                })?;
                if let Some(e) = bad {
                    return Err(e);
                }
                for (d, p) in found {
                    let r = self.must_rec(p)?;
                    if p >= v.upto || !live(p, &r.toggles, v.at) {
                        continue;
                    }
                    let x = self
                        .node_at(s.path, d)?
                        .ok_or_else(|| corrupt("a change at a node the graph lacks"))?;
                    for (i, q) in parents.iter().enumerate() {
                        if self.is_ancestor(x, *q)? {
                            touched[i].push(r.path.clone());
                        }
                    }
                }
            }
        }
        Ok(touched)
    }

    /// The nearest node at or above `n` deciding the entity's `c` or deleting it, on its first-parent ancestry.
    fn nearest_decider(&self, e: EntityId, c: &str, n: NodeId) -> Result<Option<NodeId>> {
        for s in self.segments(n)? {
            let s = s?;
            let mut best: Option<u32> = None;
            for comp in [Some(c), None] {
                let lo = keys::dec_path(e, comp, s.path);
                let hi = prefix_end(&keys::dec(e, comp, s.path, s.cut));
                if let Some((k, _)) = self.last_in(&lo, &hi)? {
                    let d = place_of(&k)?.1;
                    best = Some(best.map_or(d, |b| b.max(d)));
                }
            }
            if let Some(d) = best {
                return self.node_at(s.path, d);
            }
        }
        Ok(None)
    }

    /// The value at `n` in `v` composed from the changes alone: the deciding nodes above it in turn, each node's
    /// own changes over what is above it, down from the nearest whole write.
    fn compose_raw(&self, n: NodeId, e: EntityId, c: &str, v: View) -> Result<Merged> {
        let at = v.at;
        let mut stack: Vec<Vec<(u64, Rec)>> = Vec::new();
        let mut x = self.nearest_decider(e, c, n)?;
        let mut base = Merged::absent();
        while let Some(y) = x {
            let tail = self.own_tail(e, c, y, v)?;
            let decided = tail.first().is_some_and(|t| t.1.whole() || t.1.how == How::Delete);
            stack.push(tail);
            if decided {
                break;
            }
            let g = self.gn(y)?;
            if g.parents.len() > 1 {
                base = self.parents_value(y, e, c, v, true)?;
                break;
            }
            x = match g.first() {
                Some(p) => self.nearest_decider(e, c, p)?,
                None => None,
            };
        }
        let mut out = base;
        for tail in stack.into_iter().rev() {
            for (_, r) in &tail {
                match r.how {
                    How::Delete => out = Merged::absent(),
                    _ => {
                        let (val, ver) = r.result_at(at).ok_or_else(|| corrupt("a live change has no result"))?;
                        let shaped = self.shape(c, &self.load(val)?, ver, at)?;
                        out.set(&r.path, rules::field(&shaped, &r.path).clone());
                    }
                }
            }
        }
        Ok(out)
    }

    pub fn read(&self, n: NodeId, e: EntityId, c: &str, v: View) -> Result<Got> {
        Ok(self.value(n, e, c, v)?.got())
    }

    pub fn now_view(&self) -> View {
        View::asof(self.last)
    }

    /// Whether `x` decides the entity's `c` as of `v`: it has a cell there.
    pub fn decides_at(&self, e: EntityId, c: &str, x: NodeId, v: View) -> Result<bool> {
        Ok(self.cell_exact(e, c, x, v.at)?.is_some())
    }

    /// The entity's value of `c` at `x` once per side, where `x` holds rows for it as of `v`: where its own changes
    /// or a merge make a value no parent has. Empty where it holds none.
    pub fn row_values_at(&self, e: EntityId, c: &str, x: NodeId, v: View) -> Result<Vec<Value>> {
        match self.gnode(x)? {
            Some(g) if g.made <= v.at => {}
            _ => return Ok(vec![]),
        }
        if !self.decides_at(e, c, x, v)? {
            return Ok(vec![]);
        }
        let mine = self.value(x, e, c, v)?;
        if !self.own_since(e, c, x, 0)? {
            for p in self.parents_of(x)? {
                if self.value(p, e, c, v)? == mine {
                    return Ok(vec![]);
                }
            }
        }
        Ok(if mine.got() == Got::Absent {
            vec![]
        } else {
            mine.variants()
        })
    }

    pub fn row_values(&self, e: EntityId, c: &str, x: NodeId) -> Result<Vec<Value>> {
        self.row_values_at(e, c, x, self.now_view())
    }

    /// Every node deciding the entity's `c` or deleting it.
    pub fn cell_nodes(&self, e: EntityId, c: &str) -> Result<Vec<NodeId>> {
        let mut out = Vec::new();
        for comp in [Some(c), None] {
            for (p, d) in self.dec_places(&keys::decs(e, comp), &prefix_end(&keys::decs(e, comp)))? {
                if let Some(x) = self.node_at(p, d)? {
                    out.push(x);
                }
            }
        }
        out.sort();
        out.dedup();
        Ok(out)
    }

    fn dec_places(&self, start: &[u8], end: &[u8]) -> Result<Vec<(u64, u32)>> {
        let mut out = Vec::new();
        let mut bad = None;
        self.visit(start, end, false, |k, _| {
            match place_of(k) {
                Ok(pd) => out.push(pd),
                Err(e) => bad = Some(e),
            }
            bad.is_none()
        })?;
        bad.map_or(Ok(out), Err)
    }

    /// The nodes deciding the entity's `c` (its deletes, for none) on first-parent chains under `x`, `x` left out.
    fn decs_under(&self, e: EntityId, c: Option<&str>, x: NodeId) -> Result<Vec<NodeId>> {
        let g = self.gn(x)?;
        let mut places = self.dec_places(
            &keys::dec(e, c, g.path, g.pdepth + 1),
            &prefix_end(&keys::dec_path(e, c, g.path)),
        )?;
        let mut paths = Vec::new();
        let mut bad = None;
        let start = keys::epath_from(e, c, g.path, g.pdepth);
        self.visit(&start, &prefix_end(&keys::epaths(e, c, g.path)), false, |k, _| {
            match pos_of(k) {
                Ok(q) => paths.push(q),
                Err(e) => bad = Some(e),
            }
            bad.is_none()
        })?;
        if let Some(e) = bad {
            return Err(e);
        }
        for q in paths {
            let prefix = keys::dec_path(e, c, q);
            places.extend(self.dec_places(&prefix, &prefix_end(&prefix))?);
        }
        let mut out = Vec::new();
        for (p, d) in places {
            out.push(
                self.node_at(p, d)?
                    .ok_or_else(|| corrupt("a deciding node the graph lacks"))?,
            );
        }
        Ok(out)
    }

    /// The nodes a change of the entity's `c` at `w` reaches: `w`, the merges it is beside, and the nodes deciding the
    /// component or deleting the entity under either; in an order with every node after the nodes above it.
    pub fn reach(&self, e: EntityId, c: &str, w: NodeId) -> Result<Vec<NodeId>> {
        let mut roots = vec![w];
        roots.extend(self.merges_beside(w)?);
        let mut out: Vec<NodeId> = roots.clone();
        for r in &roots {
            for comp in [Some(c), None] {
                out.extend(self.decs_under(e, comp, *r)?);
            }
        }
        out.sort();
        out.dedup();
        let mut keyed = Vec::with_capacity(out.len());
        for x in out {
            keyed.push((self.gn(x)?.depth, x));
        }
        keyed.sort();
        Ok(keyed.into_iter().map(|k| k.1).collect())
    }

    // ---------------------------------------------------------------- entities

    pub fn present(&self, n: NodeId, e: EntityId, scope: Option<&Scope>, v: View) -> Result<bool> {
        for c in self.comps_of(e)? {
            if scope.is_some_and(|s| !rules::covers(&s.components, &c)) {
                continue;
            }
            if self.read(n, e, &c, v)? != Got::Absent {
                return Ok(true);
            }
        }
        Ok(false)
    }

    pub fn components(&self, n: NodeId, e: EntityId, scope: &Scope, v: View) -> Result<Vec<(Name, Got)>> {
        let mut out = Vec::new();
        for c in self.comps_of(e)? {
            if rules::covers(&scope.components, &c) {
                let g = self.read(n, e, &c, v)?;
                if g != Got::Absent {
                    out.push((c, g));
                }
            }
        }
        Ok(out)
    }

    pub fn matches(&self, cond: &Cond, n: NodeId, e: EntityId, scope: Option<&Scope>, v: View) -> Result<bool> {
        let mut f = ReadFacts {
            tx: self,
            n,
            e,
            v,
            scope,
        };
        rules::matches(cond, &mut f)
    }

    /// Whether the scope's entity condition holds for `e` at `n`.
    pub fn entity_in(&self, scope: &Scope, n: NodeId, e: EntityId, v: View) -> Result<bool> {
        match &scope.entities {
            None => Ok(true),
            Some(c) => self.matches(c, n, e, None, v),
        }
    }

    /// Whether `e` is a row of a query at `n` through `scope`: present, in scope, and matching.
    pub fn member(&self, cond: &Cond, n: NodeId, e: EntityId, scope: &Scope, v: View) -> Result<bool> {
        Ok(self.present(n, e, Some(scope), v)?
            && self.entity_in(scope, n, e, v)?
            && self.matches(cond, n, e, Some(scope), v)?)
    }

    pub fn scoped_read(&self, s: &Scope, n: NodeId, e: EntityId, c: &str, v: View) -> Result<Got> {
        if !rules::covers(&s.components, c) || !self.entity_in(s, n, e, v)? {
            return Ok(Got::Absent);
        }
        self.read(n, e, c, v)
    }

    pub fn scoped_components(&self, s: &Scope, n: NodeId, e: EntityId, v: View) -> Result<Vec<(Name, Got)>> {
        if !self.entity_in(s, n, e, v)? {
            return Ok(vec![]);
        }
        self.components(n, e, s, v)
    }
}

impl<K: Staging> Tx<'_, K> {
    // ---------------------------------------------------------------- cells

    /// Composes the entity's `c` at `x` anew as of this write's position, keeping a version where it changed.
    pub fn recompose(&mut self, e: EntityId, c: &str, x: NodeId) -> Result<()> {
        let now = self.last;
        let m = self.compose(x, e, c, View::asof(now))?;
        let cell = self.cell_of(c, &m, now);
        let old = self.cell_exact(e, c, x, now)?;
        if old.as_ref() == Some(&cell) {
            return Ok(());
        }
        let g = (*self.gn(x)?).clone();
        if old.is_none() {
            self.add_dec(e, Some(c), &g)?;
        }
        self.put_cell(e, c, &g, now, cell)
    }

    fn cell_of(&self, c: &str, m: &Merged, at: u64) -> Cell {
        Cell {
            value: self.tree(&m.value),
            conflicts: m
                .conflicts
                .iter()
                .map(|(p, sides)| (p.clone(), sides.iter().map(|s| self.tree(s)).collect()))
                .collect(),
            shaped: self.shaper(c, at),
        }
    }

    /// Keeps `cell` as the version of the entity's `c` at `g` from `from`, over any version from there.
    fn put_cell(&mut self, e: EntityId, c: &str, g: &super::graph::GNode, from: u64, cell: Cell) -> Result<()> {
        let key = keys::cv(e, c, g.path, g.pdepth, from);
        let old = self.get_with(&key, |b| b.map(Cell::decode).transpose())??;
        let gone: Vec<&Tree> = old.as_ref().map_or(vec![], |o| o.trees().collect());
        let now: Vec<&Tree> = cell.trees().collect();
        self.recount(&now, &gone)?;
        self.put_enc(key, &cell);
        Ok(())
    }

    /// Notes that the node `g` decides the entity's `c` (deletes it, for none), with the path index of the nodes
    /// under each node of its ancestry.
    fn add_dec(&mut self, e: EntityId, c: Option<&str>, g: &super::graph::GNode) -> Result<()> {
        let key = keys::dec(e, c, g.path, g.pdepth);
        if self.has(&key)? {
            return Ok(());
        }
        let prefix = keys::dec_path(e, c, g.path);
        let first_on_path = self.first_in(&prefix, &prefix_end(&prefix))?.is_none();
        self.put(key, &[]);
        if first_on_path {
            let head = self.path_rec(g.path)?;
            if let Some(up) = head.up {
                let segs: Vec<Seg> = self.segments(up)?.collect::<Result<_>>()?;
                for s in segs {
                    self.put(keys::epath(e, c, s.path, s.cut, g.path), &[]);
                }
            }
        }
        Ok(())
    }

    /// Takes away the note that `g` decides the entity's `c` (deletes it, for none), with every version of its cell.
    fn drop_dec(&mut self, e: EntityId, c: Option<&str>, g: &super::graph::GNode) -> Result<()>
    where
        K: Staging,
    {
        let key = keys::dec(e, c, g.path, g.pdepth);
        if !self.has(&key)? {
            return Ok(());
        }
        self.del(key);
        if let Some(c) = c {
            self.drop_versions(e, c, g, 0)?;
        }
        let prefix = keys::dec_path(e, c, g.path);
        if self.first_in(&prefix, &prefix_end(&prefix))?.is_none() {
            let head = self.path_rec(g.path)?;
            if let Some(up) = head.up {
                let segs: Vec<Seg> = self.segments(up)?.collect::<Result<_>>()?;
                for s in segs {
                    self.del(keys::epath(e, c, s.path, s.cut, g.path));
                }
            }
        }
        Ok(())
    }

    /// Takes away the versions of the entity's `c` at `g` from `from` on.
    fn drop_versions(&mut self, e: EntityId, c: &str, g: &super::graph::GNode, from: u64) -> Result<()> {
        let start = keys::cv(e, c, g.path, g.pdepth, from);
        let end = prefix_end(&keys::cv_at(e, c, g.path, g.pdepth));
        let mut gone = Vec::new();
        self.visit(&start, &end, false, |k, v| {
            gone.push((k.to_vec(), v.to_vec()));
            true
        })?;
        for (k, v) in gone {
            let cell = Cell::decode(&v)?;
            let ts: Vec<&Tree> = cell.trees().collect();
            self.recount(&[], &ts)?;
            self.del(k);
        }
        Ok(())
    }

    /// The entity's components (its deletes, for none) with changes at the nodes of path `p` from `from` to `to`.
    fn changed_in(&self, p: u64, from: u32, to: u32) -> Result<BTreeSet<(EntityId, Option<Name>)>> {
        let start = keys::pcells(p, from);
        let end = prefix_end(&keys::pcells(p, to));
        let mut found = BTreeSet::new();
        let mut bad = None;
        self.visit(&start, &end, false, |k, _| {
            let at = 1 + 16;
            let e = match u64_of(&k[at..at + 8]) {
                Ok(e) => EntityId(e),
                Err(err) => {
                    bad = Some(err);
                    return false;
                }
            };
            match super::ops::comp_at(&k[at + 8..]) {
                Ok(c) => {
                    found.insert((e, c));
                }
                Err(err) => bad = Some(err),
            }
            bad.is_none()
        })?;
        bad.map_or(Ok(found), Err)
    }

    /// The entity's components (its deletes, for none) with changes at `x`.
    pub fn changed_at(&self, x: NodeId) -> Result<BTreeSet<(EntityId, Option<Name>)>> {
        let g = self.gn(x)?;
        self.changed_in(g.path, g.pdepth, g.pdepth)
    }

    /// The entities with cells at `x`: of their own changes there, and at a merge of its sides' changes.
    pub fn deciding_at(&self, x: NodeId) -> Result<BTreeSet<EntityId>> {
        let g = self.gn(x)?;
        let mut found: BTreeSet<EntityId> = self.changed_at(x)?.into_iter().map(|f| f.0).collect();
        if g.parents.len() > 1 {
            for s in self.sides(x)? {
                found.extend(self.changed_in(s.path, s.from, s.to)?.into_iter().map(|f| f.0));
            }
        }
        Ok(found)
    }

    /// Takes away every cell at `x`, a node going from the graph: those of its own changes, and at a merge those of
    /// its sides' changes.
    pub fn forget_node_cells(&mut self, x: NodeId) -> Result<()> {
        let g = (*self.gn(x)?).clone();
        let mut found = self.changed_at(x)?;
        if g.parents.len() > 1 {
            for s in self.sides(x)? {
                found.extend(self.changed_in(s.path, s.from, s.to)?);
            }
        }
        for (e, c) in found {
            let comps = match &c {
                Some(c) => vec![c.clone()],
                None => self.comps_of(e)?,
            };
            for comp in comps {
                self.drop_dec(e, Some(&comp), &g)?;
            }
            if c.is_none() {
                self.drop_dec(e, None, &g)?;
            }
        }
        Ok(())
    }

    /// Recomposes what a change of the entity's `c` (every component, for a delete) at `w` reaches, giving the cells
    /// it recomposed.
    pub fn recompose_from(&mut self, e: EntityId, c: Option<&str>, w: NodeId) -> Result<Dirty> {
        let comps: Vec<Name> = match c {
            Some(c) => vec![c.into()],
            None => self.comps_of(e)?,
        };
        if c.is_none() {
            for m in self.merges_beside(w)? {
                let g = (*self.gn(m)?).clone();
                self.add_dec(e, None, &g)?;
            }
        }
        let mut dirty = Vec::new();
        for c in comps {
            for x in self.reach(e, &c, w)? {
                self.recompose(e, &c, x)?;
                dirty.push((e, Some(c.clone()), x));
            }
        }
        Ok(dirty)
    }

    /// Makes the cells of merge `m` for what its sides changed, giving what it made.
    pub fn merge_cells(&mut self, m: NodeId, sides: &[super::graph::Side]) -> Result<Dirty> {
        let mut found: BTreeSet<(EntityId, Option<Name>)> = BTreeSet::new();
        for s in sides {
            found.extend(self.changed_in(s.path, s.from, s.to)?);
        }
        let g = (*self.gn(m)?).clone();
        let mut dirty = Vec::new();
        for (e, c) in found {
            let comps = match c {
                Some(c) => vec![c],
                None => {
                    self.add_dec(e, None, &g)?;
                    self.comps_of(e)?
                }
            };
            for c in comps {
                self.recompose(e, &c, m)?;
                dirty.push((e, Some(c), m));
            }
        }
        dirty.sort();
        dirty.dedup();
        Ok(dirty)
    }

    /// Makes the versions of every cell of the entity's `c` again from `lo` on, as each position its value may change
    /// at composes it; and takes away the cells of nodes that no longer decide it.
    pub fn recompose_history(&mut self, e: EntityId, c: &str, lo: u64) -> Result<()> {
        let mut nodes = Vec::new();
        for (p, d) in self.dec_places(&keys::decs(e, Some(c)), &prefix_end(&keys::decs(e, Some(c))))? {
            let x = self.node_at(p, d)?.ok_or_else(|| corrupt("a deciding node the graph lacks"))?;
            nodes.push((self.gn(x)?.depth, x));
        }
        for x in self.cell_nodes(e, c)? {
            nodes.push((self.gn(x)?.depth, x));
        }
        nodes.sort();
        nodes.dedup();
        let mut keep = Vec::new();
        for (_, x) in &nodes {
            let g = (*self.gn(*x)?).clone();
            if self.still_decides(e, c, *x)? {
                self.drop_versions(e, c, &g, lo)?;
                keep.push((*x, g));
            } else {
                self.drop_dec(e, Some(c), &g)?;
            }
        }
        let now = self.last;
        for t in self.events_from(e, c, lo)? {
            if t > now {
                break;
            }
            for (x, g) in &keep {
                if g.made > t {
                    continue;
                }
                let m = self.compose(*x, e, c, View::asof(t))?;
                let cell = self.cell_of(c, &m, t);
                let prev = self.version_in(e, c, g.path, g.pdepth, t)?.map(|v| v.1);
                if prev.as_ref() != Some(&cell) {
                    if prev.is_none() {
                        self.add_dec(e, Some(c), g)?;
                    }
                    self.put_cell(e, c, g, t, cell)?;
                }
            }
        }
        Ok(())
    }

    /// The positions from `lo` on at which some cell of the entity's `c` has a version.
    pub fn cell_times(&self, e: EntityId, c: &str, lo: u64) -> Result<Vec<u64>> {
        let prefix = keys::cvs(e, c);
        let mut out = Vec::new();
        let mut bad = None;
        self.visit(&prefix, &prefix_end(&prefix), false, |k, _| {
            match pos_of(k) {
                Ok(p) if p >= lo => out.push(p),
                Ok(_) => {}
                Err(e) => bad = Some(e),
            }
            bad.is_none()
        })?;
        if let Some(e) = bad {
            return Err(e);
        }
        out.sort();
        out.dedup();
        Ok(out)
    }

    /// Whether `x` still has what decides the entity's `c` there: changes of it or deletes of the entity, or, at a
    /// merge, such changes on its sides.
    fn still_decides(&self, e: EntityId, c: &str, x: NodeId) -> Result<bool> {
        let g = self.gn(x)?;
        for comp in [Some(c), None] {
            let p = keys::own_at(e, comp, g.path, g.pdepth);
            if self.first_in(&p, &prefix_end(&p))?.is_some() {
                return Ok(true);
            }
        }
        if g.parents.len() > 1 {
            for s in self.sides(x)? {
                for comp in [Some(c), None] {
                    let start = keys::own_at(e, comp, s.path, s.from);
                    let end = prefix_end(&keys::own_at(e, comp, s.path, s.to));
                    if self.first_in(&start, &end)?.is_some() {
                        return Ok(true);
                    }
                }
            }
        }
        Ok(false)
    }

    /// The positions from `lo` on the value of the entity's `c` may change at, in order: those of the entity's log
    /// entries (its changes, reverts and markers, whose positions are those of every toggle and result of its changes
    /// too), the component's declarations', and the making of the merges among its cells.
    pub fn events_from(&self, e: EntityId, c: &str, lo: u64) -> Result<Vec<u64>> {
        let prefix = keys::eposes(e);
        let mut start = prefix.clone();
        start.extend_from_slice(&lo.to_be_bytes());
        let mut got = Vec::new();
        self.visit(&start, &prefix_end(&prefix), false, |k, _| {
            got.push(pos_of(k));
            true
        })?;
        let mut out: Vec<u64> = got.into_iter().collect::<Result<_>>()?;
        out.push(lo);
        out.extend(self.decls(c).iter().map(|d| d.0).filter(|p| *p >= lo));
        for x in self.cell_nodes(e, c)? {
            let g = self.gn(x)?;
            if g.parents.len() > 1 && g.made >= lo {
                out.push(g.made);
            }
        }
        out.sort();
        out.dedup();
        Ok(out)
    }

    // ---------------------------------------------------------------- changing

    /// What `func` makes, as a change at `pos` writing `field`, of the value before it, as of `at`; `arg` its
    /// argument.
    #[allow(clippy::too_many_arguments)]
    fn compute(
        &self,
        node: NodeId,
        e: EntityId,
        c: &str,
        f: (&Func, &Path),
        arg: &Value,
        pos: u64,
        at: u64,
    ) -> Result<Value> {
        self.apply_fn(&self.value(node, e, c, View { upto: pos, at })?, f, arg)
    }

    /// What a change function makes of `old` at `field`.
    fn apply_fn(&self, old: &Merged, (func, field): (&Func, &Path), arg: &Value) -> Result<Value> {
        if old.inside_conflict(field) {
            return Err(Error::Conflict);
        }
        let sides = old.sides_at(field);
        let args = match &sides[..] {
            [one] => vec![one.clone(), arg.clone()],
            _ => vec![Value::Nil, arg.clone(), Value::List(sides.clone().into())],
        };
        let r = self.call(func, &args)?;
        let out = if field.is_empty() {
            r
        } else if old.value == Value::Nil && r == Value::Nil {
            Value::Nil
        } else {
            rules::with_field(&old.value, field, r)?
        };
        if rules::has_ref(&out) {
            return Err(Error::invalid("a stored value can't hold a reference"));
        }
        Ok(out)
    }

    /// Enters the change at `pos`, the current record's step; `arg` is its argument's tree for a write.
    fn insert_rec(&mut self, pos: u64, r: Rec, arg: Option<&Tree>) -> Result<()> {
        let e = r.entity;
        if self.fresh(e)? {
            self.put(keys::ent(e), &[]);
        }
        let g = (*self.gn(r.node)?).clone();
        let c = r.comp.as_deref();
        if let Some(c) = c
            && !self.has(&keys::ecomp(e, c))?
        {
            self.put(keys::ecomp(e, c), &[]);
            self.put(keys::compe(c, e), &[]);
        }
        let at = keys::own_at(e, c, g.path, g.pdepth);
        if self.first_in(&at, &prefix_end(&at))?.is_none() {
            self.put(keys::pcell(g.path, g.pdepth, e, c), &[]);
        }
        self.put(keys::own(e, c, g.path, g.pdepth, pos), &[]);
        self.put(keys::ehist(e, c, g.path, pos), &super::codec::var_bytes(u64::from(g.pdepth)));
        if c.is_none() {
            self.add_dec(e, None, &g)?;
        }
        if let Some(t) = r.expires {
            self.put(keys::expiring(t, pos), &[]);
        }
        self.put(keys::epos(e, pos), &[]);
        self.hold(Holder::Entity(e));
        if let Some(t) = arg {
            self.link_root(t)?;
        }
        self.put_rec(pos, &r, None)
    }

    /// The reverts made of the entry at `p`.
    pub fn reverts_of(&self, p: u64) -> Result<BTreeSet<u64>> {
        self.all(&keys::revs(p))?.into_iter().map(|(k, _)| pos_of(&k)).collect()
    }

    /// Takes the position `p` out of the entity's index, releasing its record. A position of this write has no length
    /// yet; its record is released as the write settles.
    pub fn forget_epos(&mut self, e: EntityId, p: u64) -> Result<()> {
        let k = keys::epos(e, p);
        let len = self.get_with(&k, |b| b.filter(|b| !b.is_empty()).map(super::codec::var_of).transpose())??;
        if let Some(len) = len {
            self.release_record(p, len, e.0);
        }
        self.del(k);
        Ok(())
    }

    /// Removes changes from history with the reverts of them, giving the (entity, component or none, node) each
    /// was at.
    pub fn remove_recs(&mut self, ps: &BTreeSet<u64>) -> Result<Vec<(EntityId, Option<Name>, NodeId)>> {
        let mut gone: BTreeSet<u64> = ps.clone();
        let mut todo: Vec<u64> = ps.iter().copied().collect();
        while let Some(p) = todo.pop() {
            for r in self.reverts_of(p)? {
                if gone.insert(r) {
                    todo.push(r);
                }
            }
        }
        let mut recs = Vec::new();
        let mut revs = Vec::new();
        for p in &gone {
            match self.ent(*p)? {
                Some(Ent::Rec { .. }) => recs.push((*p, self.must_rec(*p)?)),
                Some(Ent::Revert { target, .. }) => {
                    let e = match self.bottom(target)? {
                        Some(b) => self.rec(b)?.map(|r| r.entity),
                        None => None,
                    };
                    revs.push((*p, target, e));
                }
                _ => {}
            }
        }
        for (p, target, e) in revs {
            if let Some(e) = e {
                self.forget_epos(e, p)?;
            }
            self.del(keys::rev(target, p));
        }
        let mut out = Vec::new();
        for (p, r) in recs {
            let ts: Vec<&Tree> = r.trees().collect();
            self.recount(&[], &ts)?;
            if let Some(a) = r.arg() {
                self.unlink_node(*a)?;
            }
            self.del(keys::chg(p));
            self.forget_epos(r.entity, p)?;
            if let Some(t) = r.expires {
                self.del(keys::expiring(t, p));
            }
            let g = (*self.gn(r.node)?).clone();
            let c = r.comp.as_deref();
            self.del(keys::own(r.entity, c, g.path, g.pdepth, p));
            self.del(keys::ehist(r.entity, c, g.path, p));
            let at = keys::own_at(r.entity, c, g.path, g.pdepth);
            if self.first_in(&at, &prefix_end(&at))?.is_none() {
                self.del(keys::pcell(g.path, g.pdepth, r.entity, c));
                if c.is_none() {
                    self.drop_dec(r.entity, None, &g)?;
                }
            }
            out.push((r.entity, r.comp.clone(), r.node));
        }
        Ok(out)
    }

    /// What keeping only the current value of `c` at `x` keeps: the latest live change there, made a fixed write
    /// of the whole value at `x` (none where a delete is latest), and the changes it drops.
    pub fn current_plan(&self, e: EntityId, c: &str, x: NodeId) -> Result<CurrentPlan> {
        let list: Vec<u64> = self.own_positions(e, Some(c), x)?;
        if list.is_empty() {
            return Ok((None, BTreeSet::new()));
        }
        let v = self.now_view();
        let keep = self
            .own_all(e, c, x, v)?
            .last()
            .map(|o| o.0)
            .filter(|p| list.contains(p));
        let kept = match keep {
            Some(k) => {
                let m = self.value(x, e, c, v)?;
                if !m.conflicts.is_empty() {
                    return Err(Error::Conflict);
                }
                Some((k, m.value))
            }
            None => None,
        };
        Ok((kept, list.iter().copied().filter(|p| Some(*p) != keep).collect()))
    }

    /// Applies a plan for the entity's `c` at `x`, giving where history before it was taken away.
    pub fn apply_current(&mut self, c: &str, plan: CurrentPlan) -> Result<Option<u64>> {
        let (kept, drop) = plan;
        let lo = drop.iter().next().copied();
        self.remove_recs(&drop)?;
        if let Some((k, whole)) = kept {
            let ver = self.version_at(c, self.last)?;
            let whole = self.tree(&whole);
            self.fix(k, path(&[]), whole, ver)?;
        }
        Ok(lo)
    }

    /// The argument of a change's function.
    fn arg_of(&self, r: &Rec) -> Result<Value> {
        match r.arg() {
            Some(a) => self.load_id(a),
            None => Ok(Value::Nil),
        }
    }

    /// Makes the change at `k` a fixed write of `whole` at `at`, with no history of reverts.
    pub fn fix(&mut self, k: u64, at: Path, whole: Tree, version: u32) -> Result<()> {
        if let Some(old) = self.rec(k)? {
            let mut r = old.clone();
            r.how = How::Fixed;
            r.path = at;
            r.results = vec![(k, whole, version)];
            r.toggles.clear();
            self.put_rec(k, &r, Some(&old))?;
        }
        let revs = self.reverts_of(k)?;
        self.remove_recs(&revs)?;
        Ok(())
    }

    pub fn write(&mut self, pos: u64, node: NodeId, ch: &Change) -> Result<(Dirty, Rewrites)> {
        match ch {
            Change::Write {
                entity,
                component,
                field,
                func,
                arg,
                expires,
            } => {
                let ret = self.retention(component)?;
                if (ret == Retention::Expiring) != expires.is_some() {
                    return Err(Error::invalid(
                        "an expiring component's changes, and only theirs, carry a time",
                    ));
                }
                if rules::has_ref(arg) {
                    return Err(Error::invalid("a stored value can't hold a reference"));
                }
                let arg_tree = self.tree(arg);
                let v = self.compute(node, *entity, component, (func, field), arg, pos, pos)?;
                let v = self.tree(&v);
                let ver = self.version_at(component, pos)?;
                self.insert_rec(
                    pos,
                    Rec {
                        node,
                        entity: *entity,
                        comp: Some(component.clone()),
                        path: field.clone(),
                        how: How::Func { arg: arg_tree.id() },
                        expires: *expires,
                        results: vec![(pos, v, ver)],
                        toggles: vec![],
                    },
                    Some(&arg_tree),
                )?;
                let mut dirty = vec![(*entity, Some(component.clone()), node)];
                dirty.extend(self.recompose_from(*entity, Some(component), node)?);
                let mut rewrites = vec![];
                if ret != Retention::Full {
                    let plan = self.current_plan(*entity, component, node)?;
                    if let Some(lo) = self.apply_current(component, plan)? {
                        rewrites.push((*entity, Some(component.clone()), lo));
                    }
                }
                Ok((dirty, rewrites))
            }
            Change::Delete { entity } => {
                self.insert_rec(
                    pos,
                    Rec {
                        node,
                        entity: *entity,
                        comp: None,
                        path: path(&[]),
                        how: How::Delete,
                        expires: None,
                        results: vec![],
                        toggles: vec![],
                    },
                    None,
                )?;
                let mut dirty = vec![(*entity, None, node)];
                dirty.extend(self.recompose_from(*entity, None, node)?);
                let mut rewrites = vec![];
                for c in self.comps_of(*entity)? {
                    if self.retention(&c)? != Retention::Full {
                        let plan = self.current_plan(*entity, &c, node)?;
                        if let Some(lo) = self.apply_current(&c, plan)? {
                            rewrites.push((*entity, Some(c.clone()), lo));
                        }
                    }
                }
                Ok((dirty, rewrites))
            }
            Change::Revert { position } => {
                let target = position.0;
                let bottom = self.bottom(target)?;
                let entity = match bottom {
                    Some(b) => self.must_rec(b)?.entity,
                    None => return Err(Error::invalid("only a change or a revert can be reverted")),
                };
                self.put_toggles(target, pos, &[]);
                self.put(keys::epos(entity, pos), &[]);
                self.hold(Holder::Entity(entity));
                Ok((self.revert(pos, target)?, vec![]))
            }
        }
    }

    fn put_toggles(&mut self, target: u64, r: u64, toggles: &[(u64, bool)]) {
        let mut w = W::new();
        put_toggles(&mut w, toggles);
        self.put(keys::rev(target, r), &w.0);
    }

    fn set_toggles(&mut self, p: u64, add: (u64, bool)) -> Result<Option<u64>> {
        match self.ent(p)? {
            Some(Ent::Rec { .. }) => {
                let old = self.must_rec(p)?;
                let mut r = old.clone();
                r.toggles.push(add);
                self.put_rec(p, &r, Some(&old))?;
                Ok(None)
            }
            Some(Ent::Revert { target, mut toggles }) => {
                toggles.push(add);
                self.put_toggles(target, p, &toggles);
                Ok(Some(target))
            }
            _ => Err(corrupt("a revert's target is no change")),
        }
    }

    /// Reverts the entry at `target` from `pos`, and re-runs what read what that changed.
    pub fn revert(&mut self, pos: u64, target: u64) -> Result<Dirty> {
        if target >= pos || !matches!(self.ent(target)?, Some(Ent::Rec { .. } | Ent::Revert { .. })) {
            return Err(Error::invalid("only a change or a revert can be reverted"));
        }
        if !self.ent_live(target, pos)? {
            return Err(Error::invalid("that is already undone"));
        }
        // An entry is live while no live revert targets it; from the new revert down, set that where it changed.
        let mut cur = target;
        loop {
            let live_now = self.ent_live(cur, pos)?;
            let mut should = true;
            for r in self.reverts_of(cur)? {
                if self.revert_toggles(cur, r)?.is_some_and(|t| live(r, &t, pos)) {
                    should = false;
                    break;
                }
            }
            if live_now == should {
                break;
            }
            match self.set_toggles(cur, (pos, should))? {
                Some(t) => cur = t,
                None => break,
            }
        }
        let b = self
            .bottom(target)?
            .ok_or_else(|| corrupt("a revert reaches no change"))?;
        self.rerun(pos, b)
    }

    /// Re-runs, as of `pos`, the change at `b` (when it is live again) and every live change after it that its
    /// value reaches, recomposing what each reaches as it goes.
    pub fn rerun(&mut self, pos: u64, b: u64) -> Result<Dirty> {
        let r = self.must_rec(b)?;
        let comps: Vec<Name> = match &r.comp {
            Some(c) => vec![c.clone()],
            None => self.comps_of(r.entity)?,
        };
        let mut dirty: Dirty = vec![(r.entity, r.comp.clone(), r.node)];
        dirty.extend(self.recompose_from(r.entity, r.comp.as_deref(), r.node)?);
        for c in comps {
            let mut todo: Vec<(u64, Rec)> = Vec::new();
            for x in self.reach(r.entity, &c, r.node)? {
                todo.extend(self.writes_at(r.entity, &c, x)?.into_iter().filter(|w| w.0 >= b));
            }
            todo.sort_by_key(|t| t.0);
            for (p, y) in todo {
                if !matches!(y.how, How::Func { .. }) || !live(p, &y.toggles, pos) {
                    continue;
                }
                let (func, field) = self.func_of(p)?;
                let v = self.compute(y.node, r.entity, &c, (&func, &field), &self.arg_of(&y)?, p, pos)?;
                let v = self.tree(&v);
                let ver = self.version_at(&c, pos)?;
                if y.result_at(pos).map(|(o, over)| (o.clone(), over)) != Some((v.clone(), ver)) {
                    let mut z = y.clone();
                    z.results.push((pos, v, ver));
                    self.put_rec(p, &z, Some(&y))?;
                    dirty.extend(self.recompose_from(r.entity, Some(&c), y.node)?);
                }
                dirty.push((r.entity, Some(c.clone()), y.node));
            }
        }
        Ok(dirty)
    }

    /// Recomputes every result and every revert's effect of the entity from its history alone, in position order,
    /// and then its cells.
    pub fn replay_entity(&mut self, e: EntityId) -> Result<()> {
        let ps: Vec<u64> = self
            .all(&keys::eposes(e))?
            .into_iter()
            .map(|(k, _)| pos_of(&k))
            .collect::<Dec<_>>()?;
        for p in &ps {
            match self.ent(*p)? {
                Some(Ent::Rec { .. }) => {
                    let old = self.must_rec(*p)?;
                    let mut r = old.clone();
                    r.toggles.clear();
                    if let How::Func { .. } = r.how {
                        r.results.clear();
                    }
                    if r != old {
                        self.put_rec(*p, &r, Some(&old))?;
                    }
                }
                Some(Ent::Revert { target, toggles }) if !toggles.is_empty() => {
                    self.put_toggles(target, *p, &[]);
                }
                _ => {}
            }
        }
        for p in ps {
            match self.ent(p)? {
                Some(Ent::Rec { .. }) => {
                    let old = self.must_rec(p)?;
                    if let How::Func { .. } = old.how {
                        let c = old.comp.clone().ok_or_else(|| corrupt("a write of no component"))?;
                        let (func, field) = self.func_of(p)?;
                        let before = self.compose_raw(old.node, e, &c, View { upto: p, at: p })?;
                        let v = self.apply_fn(&before, (&func, &field), &self.arg_of(&old)?)?;
                        let v = self.tree(&v);
                        let ver = self.version_at(&c, p)?;
                        let mut r = old.clone();
                        r.results = vec![(p, v, ver)];
                        self.put_rec(p, &r, Some(&old))?;
                    }
                }
                Some(Ent::Revert { target, .. }) => {
                    self.toggle_only(p, target)?;
                }
                _ => {}
            }
        }
        Ok(())
    }

    /// Sets what the revert at `pos` of `target` toggles, re-running from its bottom from changes alone.
    fn toggle_only(&mut self, pos: u64, target: u64) -> Result<()> {
        if !self.ent_live(target, pos)? {
            return Err(Error::invalid("that is already undone"));
        }
        let mut cur = target;
        loop {
            let live_now = self.ent_live(cur, pos)?;
            let mut should = true;
            for r in self.reverts_of(cur)? {
                if self.revert_toggles(cur, r)?.is_some_and(|t| live(r, &t, pos)) {
                    should = false;
                    break;
                }
            }
            if live_now == should {
                break;
            }
            match self.set_toggles(cur, (pos, should))? {
                Some(t) => cur = t,
                None => break,
            }
        }
        let b = self.bottom(target)?.ok_or_else(|| corrupt("a revert reaches no change"))?;
        let r = self.must_rec(b)?;
        let comps: Vec<Name> = match &r.comp {
            Some(c) => vec![c.clone()],
            None => self.comps_of(r.entity)?,
        };
        for c in comps {
            let mut todo: Vec<(u64, Rec)> = Vec::new();
            for x in self.cell_nodes(r.entity, &c)? {
                if self.is_ancestor(r.node, x)? {
                    todo.extend(self.writes_at(r.entity, &c, x)?.into_iter().filter(|w| w.0 >= b));
                }
            }
            todo.sort_by_key(|t| t.0);
            for (p, y) in todo {
                if !matches!(y.how, How::Func { .. }) || !live(p, &y.toggles, pos) {
                    continue;
                }
                let (func, field) = self.func_of(p)?;
                let before = self.compose_raw(y.node, r.entity, &c, View { upto: p, at: pos })?;
                let v = self.apply_fn(&before, (&func, &field), &self.arg_of(&y)?)?;
                let v = self.tree(&v);
                let ver = self.version_at(&c, pos)?;
                if y.result_at(pos).map(|(o, over)| (o.clone(), over)) != Some((v.clone(), ver)) {
                    let mut z = y.clone();
                    z.results.push((pos, v, ver));
                    self.put_rec(p, &z, Some(&y))?;
                }
            }
        }
        Ok(())
    }

}

pub struct ReadFacts<'a, 'b, K: Keys> {
    pub tx: &'a Tx<'b, K>,
    pub n: NodeId,
    pub e: EntityId,
    pub v: View,
    pub scope: Option<&'a Scope>,
}

impl<K: Keys> Facts for ReadFacts<'_, '_, K> {
    fn entity(&self) -> EntityId {
        self.e
    }

    fn sides(&mut self, c: &str) -> Result<Vec<Value>> {
        if self.scope.is_some_and(|s| !rules::covers(&s.components, c)) {
            return Ok(vec![]);
        }
        Ok(self.tx.read(self.n, self.e, c, self.v)?.sides())
    }

    fn run(&self, f: &Func, args: &[Value]) -> Result<Value> {
        self.tx.call(f, args)
    }
}
