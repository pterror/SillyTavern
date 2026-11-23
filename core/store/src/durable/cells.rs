//! Changes and what they hold over time: each change with its results (each from the position it was computed at)
//! and its toggles (when it was live), and the value of a component at a node, composed from the changes above it as
//! of any position. What a position did is its record in the log; a change's entry keeps only what reads compose
//! values from, and its argument by content id.

use std::collections::BTreeSet;

use st_core_value::tree::Id;

use super::codec::{Dec, Enc, R, Sink, W, corrupt, u64_of};
use super::content::Tree;
use super::disk::{Keys, Staging};
use super::keys;
use super::tx::{Holder, IdMap, Tx};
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

    pub fn key(&self, pos: u64) -> Vec<u8> {
        match &self.comp {
            Some(c) => keys::cell(self.entity, c, self.node, pos),
            None => keys::del(self.entity, self.node, pos),
        }
    }

    fn write<S: Sink>(&self, w: &mut W<S>) {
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

    pub fn decode_stored(b: &[u8]) -> Dec<Rec> {
        Rec::decode(b)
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

    /// The blobs and holds this change keeps itself: those its results' roots name.
    pub fn kept(&self, out: &mut impl FnMut(Kept)) {
        for t in self.trees() {
            t.kept(out);
        }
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

/// What changes an entity has: per component it has ever had a change to, the nodes with changes to it now; and
/// the nodes with deletes of it.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Sum {
    pub comps: Vec<(Name, Vec<NodeId>)>,
    pub dels: Vec<NodeId>,
}

impl Sum {
    fn write<S: Sink>(&self, w: &mut W<S>) {
        w.var(self.comps.len() as u64);
        for (c, ns) in &self.comps {
            w.name(c).var(ns.len() as u64);
            ns.iter().for_each(|n| {
                w.var(n.0);
            });
        }
        w.var(self.dels.len() as u64);
        self.dels.iter().for_each(|n| {
            w.var(n.0);
        });
    }

    fn decode(b: &[u8]) -> Dec<Sum> {
        let mut r = R::new(b);
        let mut comps = Vec::new();
        for _ in 0..r.var()? {
            let c = r.name()?;
            let n = r.var()?;
            comps.push((c, (0..n).map(|_| r.var().map(NodeId)).collect::<Dec<_>>()?));
        }
        let n = r.var()?;
        Ok(Sum {
            comps,
            dels: (0..n).map(|_| r.var().map(NodeId)).collect::<Dec<_>>()?,
        })
    }

    pub fn nodes(&self, c: &str) -> &[NodeId] {
        self.comps.iter().find(|x| &*x.0 == c).map_or(&[], |x| &x.1)
    }

    pub fn is_empty(&self) -> bool {
        self.comps.is_empty() && self.dels.is_empty()
    }
}

/// The nodes where `sum` says its entity has changes to `c`, or deletes of it.
pub fn nodes_of(sum: &Sum, c: &str) -> Vec<NodeId> {
    let mut out: Vec<NodeId> = sum.nodes(c).iter().chain(&sum.dels).copied().collect();
    out.sort();
    out.dedup();
    out
}

/// What one step changed: (entity, component or every one, node).
pub type Dirty = Vec<(EntityId, Option<Name>, NodeId)>;

/// What a step took away from history: the entity's component (or every one) before this position reads anew.
pub type Rewrites = Vec<(EntityId, Option<Name>, u64)>;

/// The change a component keeping only its current value keeps at a node, with the whole value it fixes, and
/// the changes it drops.
pub type CurrentPlan = (Option<(u64, Value)>, BTreeSet<u64>);

/// What reading one entity's component remembers within a read: each node's own live changes and ancestry.
pub struct Ctx {
    pub e: EntityId,
    pub c: Name,
    pub v: View,
    pub cands: Vec<NodeId>,
    dels: Vec<NodeId>,
    own: IdMap<NodeId, std::rc::Rc<Vec<(u64, Rec)>>>,
    above: IdMap<(NodeId, NodeId), bool>,
    memo: IdMap<NodeId, Merged>,
}

fn pos_of(k: &[u8]) -> Dec<u64> {
    u64_of(&k[k.len() - 8..])
}

impl<K: Keys> Tx<'_, K> {
    /// What the position `pos` did, from its record, while history keeps it.
    pub fn ent(&self, pos: u64) -> Result<Option<Ent>> {
        let Some(rec) = self.record_at(pos)? else {
            return Ok(None);
        };
        self.ent_of(pos, &super::ops::read_at(&rec)?)
    }

    /// What the position `pos`, whose record holds `at`, did, while history keeps it.
    pub fn ent_of(&self, pos: u64, at: &super::ops::At) -> Result<Option<Ent>> {
        use super::ops::At;
        Ok(match at {
            At::Change(node, Change::Write { entity, component, .. }) => self
                .has(&keys::cell(*entity, component, *node, pos))?
                .then(|| Ent::Rec {
                    entity: *entity,
                    comp: Some(component.clone()),
                    node: *node,
                }),
            At::Change(node, Change::Delete { entity }) => self.has(&keys::del(*entity, *node, pos))?.then_some(Ent::Rec {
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
        let Some(Ent::Rec { entity, comp, node }) = self.ent(pos)? else {
            return Ok(None);
        };
        let key = match &comp {
            Some(c) => keys::cell(entity, c, node, pos),
            None => keys::del(entity, node, pos),
        };
        self.get(&key)?.map(|b| Rec::decode(&b)).transpose()
    }

    fn must_rec(&self, pos: u64) -> Result<Rec> {
        self.rec(pos)?
            .ok_or_else(|| corrupt("a change history names is missing"))
    }

    /// The function, field and argument of the change at `pos`, from its record.
    pub fn write_at(&self, pos: u64) -> Result<(Func, Path, Value)> {
        let rec = self.record_at(pos)?.ok_or_else(|| corrupt("a change's record is missing"))?;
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
        let mut gone: Vec<&Tree> = old.map_or(vec![], |o| o.trees().collect());
        let mut now: Vec<&Tree> = Vec::new();
        for t in r.trees() {
            match gone.iter().position(|g| *g == t) {
                Some(i) => {
                    gone.swap_remove(i);
                }
                None => now.push(t),
            }
        }
        for t in now {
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
        if let Some(a) = old.and_then(Rec::arg)
            && r.arg() != Some(a)
        {
            self.unlink_node(*a)?;
        }
        self.put_enc(r.key(pos), r);
        Ok(())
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

    // ---------------------------------------------------------------- reading history

    /// What changes the entity has.
    pub fn sum(&self, e: EntityId) -> Result<std::rc::Rc<Sum>> {
        Ok(std::rc::Rc::new(
            self.get_with(&keys::sum(e), |b| b.map(Sum::decode).transpose())??
                .unwrap_or_default(),
        ))
    }

    pub fn put_sum(&mut self, e: EntityId, s: Sum)
    where
        K: Staging,
    {
        if s.is_empty() {
            self.del(keys::sum(e));
        } else {
            self.put_enc(keys::sum(e), &s);
        }
    }

    /// The merges beside a node where the entity has a change to `c` or a delete: some may hold rows of it.
    pub fn merges_of(&self, e: EntityId, c: &str) -> Result<Vec<NodeId>> {
        let mut out = Vec::new();
        for prefix in [keys::emerges(e, Some(c)), keys::emerges(e, None)] {
            self.visit(&prefix, &super::codec::prefix_end(&prefix), false, |k, _| {
                out.push(u64_of(&k[k.len() - 8..]).map(NodeId));
                true
            })?;
        }
        out.into_iter().collect()
    }

    /// The nodes with changes to the entity's `c`, or deletes of it.
    pub fn cell_nodes(&self, e: EntityId, c: &str) -> Result<Vec<NodeId>> {
        Ok(nodes_of(&*self.sum(e)?, c))
    }

    /// The positions of the writes to the entity's `c` at `x`, in order.
    pub fn writes_at(&self, e: EntityId, c: &str, x: NodeId) -> Result<Vec<(u64, Rec)>> {
        self.all(&keys::cell_at(e, c, x))?
            .into_iter()
            .map(|(k, v)| Ok((pos_of(&k)?, Rec::decode(&v)?)))
            .collect()
    }

    pub fn dels_at(&self, e: EntityId, x: NodeId) -> Result<Vec<(u64, Rec)>> {
        self.all(&keys::dels_at(e, x))?
            .into_iter()
            .map(|(k, v)| Ok((pos_of(&k)?, Rec::decode(&v)?)))
            .collect()
    }

    /// Up to `limit` of the changes at `x` to the entity's `c` and its deletes there before `hi`, newest first; `dels`
    /// whether the entity has deletes at `x`.
    pub fn newest(&self, e: EntityId, c: &str, x: NodeId, hi: u64, limit: usize, dels: bool) -> Result<Vec<(u64, Rec)>> {
        let mut out = Vec::new();
        let ranges = [
            (keys::cell_at(e, c, x), keys::cell(e, c, x, hi)),
            (keys::dels_at(e, x), keys::del(e, x, hi)),
        ];
        for (start, end) in &ranges[..1 + usize::from(dels)] {
            for (k, v) in self.scan(start, end, limit, true)? {
                out.push((pos_of(&k)?, Rec::decode(&v)?));
            }
        }
        out.sort_by_key(|o| std::cmp::Reverse(o.0));
        out.truncate(limit);
        Ok(out)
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
    /// value (or deletes) on, in position order. Read newest first, so a long history at one node costs what
    /// its last whole write left.
    fn own_tail(&self, e: EntityId, c: &str, x: NodeId, v: View, has_dels: bool) -> Result<Vec<(u64, Rec)>> {
        let mut dels: Vec<(u64, Rec)> = if has_dels { self.dels_at(e, x)? } else { vec![] };
        dels.retain(|(p, r)| *p < v.upto && live(*p, &r.toggles, v.at));
        let mut dels = dels.into_iter().rev().peekable();
        let mut out: Vec<(u64, Rec)> = Vec::new();
        let mut bad = None;
        let mut deleted = false;
        self.visit(&keys::cell_at(e, c, x), &keys::cell(e, c, x, v.upto), true, |k, b| {
            let rec = pos_of(k).and_then(|p| Ok((p, Rec::decode(b)?)));
            let (p, r) = match rec {
                Ok(pr) => pr,
                Err(err) => {
                    bad = Some(err);
                    return false;
                }
            };
            if dels.peek().is_some_and(|d| d.0 > p) {
                deleted = true;
                return false;
            }
            if !live(p, &r.toggles, v.at) {
                return true;
            }
            let whole = r.path.is_empty();
            out.push((p, r));
            !whole
        })?;
        if let Some(err) = bad {
            return Err(err);
        }
        let whole = out.last().is_some_and(|o| o.1.path.is_empty());
        if deleted || !whole {
            out.extend(dels.next());
        }
        out.reverse();
        Ok(out)
    }

    pub fn ctx(&self, e: EntityId, c: &str, v: View) -> Result<Ctx> {
        let sum = self.sum(e)?;
        let mut cands: Vec<NodeId> = sum.nodes(c).iter().chain(&sum.dels).copied().collect();
        cands.sort();
        cands.dedup();
        Ok(Ctx {
            e,
            c: c.into(),
            v,
            cands,
            dels: sum.dels.clone(),
            own: IdMap::default(),
            above: IdMap::default(),
            memo: IdMap::default(),
        })
    }

    fn own(&self, cx: &mut Ctx, x: NodeId) -> Result<std::rc::Rc<Vec<(u64, Rec)>>> {
        if let Some(o) = cx.own.get(&x) {
            return Ok(o.clone());
        }
        let o = if cx.cands.binary_search(&x).is_ok() {
            std::rc::Rc::new(self.own_tail(cx.e, &cx.c, x, cx.v, cx.dels.contains(&x))?)
        } else {
            std::rc::Rc::new(vec![])
        };
        cx.own.insert(x, o.clone());
        Ok(o)
    }

    fn anc(&self, cx: &mut Ctx, a: NodeId, n: NodeId) -> Result<bool> {
        if let Some(b) = cx.above.get(&(a, n)) {
            return Ok(*b);
        }
        let b = self.is_ancestor(a, n)?;
        cx.above.insert((a, n), b);
        Ok(b)
    }

    /// Whether the value at `x` is made there: by a change of its own, or by a merge.
    fn decides(&self, cx: &mut Ctx, x: NodeId) -> Result<bool> {
        Ok(self.is_merge(x)? || !self.own(cx, x)?.is_empty())
    }

    /// The entity's `c` at `n`: what its parents give (merged at a merge), with the node's own changes written over
    /// it in order, each at its path.
    pub fn value(&self, n: NodeId, e: EntityId, c: &str, v: View) -> Result<Merged> {
        if let Some(m) = self.read_again(n, e, c, v) {
            return Ok(m);
        }
        let mut cx = self.ctx(e, c, v)?;
        let m = self.value_in(&mut cx, n)?;
        self.read_now(n, e, c, v, &m);
        Ok(m)
    }

    pub fn value_in(&self, cx: &mut Ctx, n: NodeId) -> Result<Merged> {
        if let Some(m) = cx.memo.get(&n) {
            return Ok(m.clone());
        }
        let mut reached = false;
        for x in cx.cands.clone() {
            if self.anc(cx, x, n)? {
                reached = true;
                break;
            }
        }
        let out = if !reached {
            Merged::absent()
        } else if self.decides(cx, n)? {
            self.compose(cx, n)?
        } else {
            let mut best: Option<(u32, NodeId)> = None;
            for x in cx.cands.clone() {
                if x != n && self.anc(cx, x, n)? && !self.own(cx, x)?.is_empty() {
                    let d = self.depth(x)?;
                    if best.is_none_or(|b| d > b.0) {
                        best = Some((d, x));
                    }
                }
            }
            if let Some(m) = self.merge_of(n)?
                && m != n
            {
                let d = self.depth(m)?;
                if best.is_none_or(|b| d > b.0) {
                    best = Some((d, m));
                }
            }
            match best {
                Some((_, x)) => self.value_in(cx, x)?,
                None => Merged::absent(),
            }
        };
        cx.memo.insert(n, out.clone());
        Ok(out)
    }

    fn compose(&self, cx: &mut Ctx, n: NodeId) -> Result<Merged> {
        let ps = self.parents_of(n)?;
        let mut out = match ps.len() {
            0 => Merged::absent(),
            1 => self.value_in(cx, ps[0])?,
            _ => {
                let mut vals = Vec::new();
                for p in &ps {
                    vals.push(self.value_in(cx, *p)?);
                }
                let mut touched = vec![Vec::new(); ps.len()];
                for x in cx.cands.clone() {
                    let mut shared = true;
                    for q in &ps {
                        if !self.anc(cx, x, *q)? {
                            shared = false;
                            break;
                        }
                    }
                    if shared {
                        continue;
                    }
                    for (i, p) in ps.iter().enumerate() {
                        if self.anc(cx, x, *p)? {
                            for (_, r) in self.own(cx, x)?.iter() {
                                touched[i].push(r.path.clone());
                            }
                        }
                    }
                }
                rules::merge(&vals, &touched)
            }
        };
        let at = cx.v.at;
        for (_, r) in self.own(cx, n)?.iter() {
            match r.how {
                How::Delete => out = Merged::absent(),
                _ => {
                    let (val, ver) = r.result_at(at).ok_or_else(|| corrupt("a live change has no result"))?;
                    let shaped = self.shape(&cx.c, &self.load(val)?, ver, at)?;
                    out.set(&r.path, rules::field(&shaped, &r.path).clone());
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

    /// The entity's value of `c` at `x` once per side, where `x` holds rows for it as of `v`: where its own changes
    /// or a merge make a value no parent has. Empty where it holds none.
    pub fn row_values_at(&self, e: EntityId, c: &str, x: NodeId, v: View) -> Result<Vec<Value>> {
        match self.gnode(x)? {
            Some(g) if g.made <= v.at => {}
            _ => return Ok(vec![]),
        }
        let mut cx = self.ctx(e, c, v)?;
        if !self.decides(&mut cx, x)? {
            return Ok(vec![]);
        }
        let mine = self.value_in(&mut cx, x)?;
        if self.own(&mut cx, x)?.is_empty() {
            for p in self.parents_of(x)? {
                if self.value_in(&mut cx, p)? == mine {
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

    // ---------------------------------------------------------------- entities

    /// The components the entity has ever had a change to.
    pub fn comps_of(&self, e: EntityId) -> Result<Vec<Name>> {
        Ok(self.sum(e)?.comps.iter().map(|c| c.0.clone()).collect())
    }

    /// Whether no change has ever been made to `e`.
    pub fn fresh(&self, e: EntityId) -> Result<bool> {
        Ok(self.sum(e)?.is_empty())
    }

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

    // ---------------------------------------------------------------- changing

    /// What `func` makes, as a change at `pos` writing `field`, of the value before it, as of `at`; `arg` its
    /// argument.
    #[allow(clippy::too_many_arguments)]
    fn compute(
        &self,
        node: NodeId,
        e: EntityId,
        c: &str,
        (func, field): (&Func, &Path),
        arg: &Value,
        pos: u64,
        at: u64,
    ) -> Result<Value> {
        let old = self.value(node, e, c, View { upto: pos, at })?;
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
    fn insert_rec(&mut self, pos: u64, r: Rec, arg: Option<&Tree>) -> Result<()>
    where
        K: Staging,
    {
        let e = r.entity;
        let mut sum = (*self.sum(e)?).clone();
        if sum.is_empty() {
            self.put(keys::ent(e), &[]);
        }
        match &r.comp {
            Some(c) => {
                let at = match sum.comps.binary_search_by(|x| (*x.0).cmp(c)) {
                    Ok(i) => i,
                    Err(i) => {
                        sum.comps.insert(i, (c.clone(), vec![]));
                        self.put(keys::compe(c, e), &[]);
                        i
                    }
                };
                let ns = &mut sum.comps[at].1;
                if let Err(i) = ns.binary_search(&r.node) {
                    ns.insert(i, r.node);
                    self.put(keys::nodecell(r.node, e, Some(c)), &[]);
                    for m in self.merges_beside(r.node)? {
                        self.put(keys::emerge(e, Some(c), m), &[]);
                    }
                }
            }
            None => {
                if let Err(i) = sum.dels.binary_search(&r.node) {
                    sum.dels.insert(i, r.node);
                    self.put(keys::nodecell(r.node, e, None), &[]);
                    for m in self.merges_beside(r.node)? {
                        self.put(keys::emerge(e, None, m), &[]);
                    }
                }
            }
        }
        self.put_sum(e, sum);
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
    pub fn forget_epos(&mut self, e: EntityId, p: u64) -> Result<()>
    where
        K: Staging,
    {
        let k = keys::epos(e, p);
        let len = self.get_with(&k, |b| b.filter(|b| !b.is_empty()).map(super::codec::var_of).transpose())??;
        if let Some(len) = len {
            self.release_record(p, len, e.0);
        }
        self.del(k);
        Ok(())
    }

    /// Removes changes from history with the reverts of them.
    pub fn remove_recs(&mut self, ps: &BTreeSet<u64>) -> Result<()>
    where
        K: Staging,
    {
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
        for (p, r) in recs {
            let mut was = Vec::new();
            r.kept(&mut |k| was.push(k));
            for k in was {
                self.keep_count(k, -1)?;
            }
            for t in r.trees() {
                self.unlink_tree(t)?;
            }
            if let Some(a) = r.arg() {
                self.unlink_node(*a)?;
            }
            self.del(r.key(p));
            self.forget_epos(r.entity, p)?;
            if let Some(t) = r.expires {
                self.del(keys::expiring(t, p));
            }
            let mut sum = (*self.sum(r.entity)?).clone();
            match &r.comp {
                Some(c) => {
                    if self
                        .scan_prefix(&keys::cell_at(r.entity, c, r.node), 1, false)?
                        .is_empty()
                    {
                        if let Some(x) = sum.comps.iter_mut().find(|x| x.0 == *c) {
                            x.1.retain(|n| *n != r.node);
                        }
                        self.del(keys::nodecell(r.node, r.entity, Some(c)));
                    }
                }
                None => {
                    if self.scan_prefix(&keys::dels_at(r.entity, r.node), 1, false)?.is_empty() {
                        sum.dels.retain(|n| *n != r.node);
                        self.del(keys::nodecell(r.node, r.entity, None));
                    }
                }
            }
            self.put_sum(r.entity, sum);
        }
        Ok(())
    }

    /// What keeping only the current value of `c` at `x` keeps: the latest live change there, made a fixed write
    /// of the whole value at `x` (none where a delete is latest), and the changes it drops.
    pub fn current_plan(&self, e: EntityId, c: &str, x: NodeId) -> Result<CurrentPlan> {
        let list: Vec<u64> = self.writes_at(e, c, x)?.into_iter().map(|w| w.0).collect();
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
    pub fn apply_current(&mut self, e: EntityId, c: &str, x: NodeId, plan: CurrentPlan) -> Result<Option<u64>>
    where
        K: Staging,
    {
        let (kept, drop) = plan;
        let lo = drop.iter().next().copied();
        self.remove_recs(&drop)?;
        if let Some((k, whole)) = kept {
            let ver = self.version_at(c, self.last)?;
            let whole = self.tree(&whole);
            self.fix(keys::cell(e, c, x, k), k, path(&[]), whole, ver)?;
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

    /// Makes the change at `k`, whose entry is at `key`, a fixed write of `whole` at `at`, with no history of
    /// reverts.
    pub fn fix(&mut self, key: Vec<u8>, k: u64, at: Path, whole: Tree, version: u32) -> Result<()>
    where
        K: Staging,
    {
        if let Some(old) = self.get(&key)?.map(|b| Rec::decode(&b)).transpose()? {
            let mut r = old.clone();
            r.how = How::Fixed;
            r.path = at;
            r.results = vec![(k, whole, version)];
            r.toggles.clear();
            self.put_rec(k, &r, Some(&old))?;
        }
        let revs = self.reverts_of(k)?;
        self.remove_recs(&revs)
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

    pub fn write(&mut self, pos: u64, node: NodeId, ch: &Change) -> Result<(Dirty, Rewrites)>
    where
        K: Staging,
    {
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
                let mut rewrites = vec![];
                if ret != Retention::Full {
                    let plan = self.current_plan(*entity, component, node)?;
                    if let Some(lo) = self.apply_current(*entity, component, node, plan)? {
                        rewrites.push((*entity, Some(component.clone()), lo));
                    }
                }
                Ok((vec![(*entity, Some(component.clone()), node)], rewrites))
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
                let mut rewrites = vec![];
                for c in self.comps_of(*entity)? {
                    if self.retention(&c)? != Retention::Full {
                        let plan = self.current_plan(*entity, &c, node)?;
                        if let Some(lo) = self.apply_current(*entity, &c, node, plan)? {
                            rewrites.push((*entity, Some(c.clone()), lo));
                        }
                    }
                }
                Ok((vec![(*entity, None, node)], rewrites))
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

    fn put_toggles(&mut self, target: u64, r: u64, toggles: &[(u64, bool)])
    where
        K: Staging,
    {
        let mut w = W::new();
        put_toggles(&mut w, toggles);
        self.put(keys::rev(target, r), &w.0);
    }

    fn set_toggles(&mut self, p: u64, add: (u64, bool)) -> Result<Option<u64>>
    where
        K: Staging,
    {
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
    pub fn revert(&mut self, pos: u64, target: u64) -> Result<Dirty>
    where
        K: Staging,
    {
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
    /// value reaches.
    pub fn rerun(&mut self, pos: u64, b: u64) -> Result<Dirty>
    where
        K: Staging,
    {
        let r = self.must_rec(b)?;
        let comps: Vec<Name> = match &r.comp {
            Some(c) => vec![c.clone()],
            None => self.comps_of(r.entity)?,
        };
        let mut dirty: Dirty = vec![(r.entity, r.comp.clone(), r.node)];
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
                let v = self.compute(y.node, r.entity, &c, (&func, &field), &self.arg_of(&y)?, p, pos)?;
                let v = self.tree(&v);
                let ver = self.version_at(&c, pos)?;
                if y.result_at(pos).map(|(o, over)| (o.clone(), over)) != Some((v.clone(), ver)) {
                    let mut z = y.clone();
                    z.results.push((pos, v, ver));
                    self.put_rec(p, &z, Some(&y))?;
                }
                dirty.push((r.entity, Some(c.clone()), y.node));
            }
        }
        Ok(dirty)
    }

    /// Recomputes every result and every revert's effect of the entity from its history alone, in position order.
    pub fn replay_entity(&mut self, e: EntityId) -> Result<()>
    where
        K: Staging,
    {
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
                        let v = self.compute(old.node, e, &c, (&func, &field), &self.arg_of(&old)?, p, p)?;
                        let v = self.tree(&v);
                        let ver = self.version_at(&c, p)?;
                        let mut r = old.clone();
                        r.results = vec![(p, v, ver)];
                        self.put_rec(p, &r, Some(&old))?;
                    }
                }
                Some(Ent::Revert { target, .. }) => {
                    self.revert(p, target)?;
                }
                _ => {}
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

impl Enc for Rec {
    fn enc<S: Sink>(&self, w: &mut W<S>) {
        self.write(w);
    }
}


impl Enc for Sum {
    fn enc<S: Sink>(&self, w: &mut W<S>) {
        self.write(w);
    }
}
