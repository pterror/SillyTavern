//! Changes and what they hold over time: each change with its results (each from the position it was computed at)
//! and its toggles (when it was live), the log of every position, and the value of a component at a node,
//! composed from the changes above it as of any position.

use std::collections::{BTreeSet, HashMap};

use super::codec::{Dec, Enc, R, Sink, W, corrupt, u64_of};
use super::content::Tree;
use super::disk::{Keys, Staging};
use super::keys;
use super::tx::Tx;
use crate::interface::*;
use crate::rules::{self, Facts, Merged};

/// Which changes a read sees: those before `upto`, live and with their results as of `at`.
#[derive(Clone, Copy, Debug)]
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
    Func { field: Path, func: Func, arg: Tree },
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
            How::Func { field, func, arg } => {
                w.byte(0).path(field).bytes(&func.0).bytes(&arg.enc);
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
                let field = r.path()?;
                let func = Func(r.bytes()?.into());
                How::Func {
                    field,
                    func,
                    arg: Tree::stored(r.bytes()?),
                }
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

    /// Its results and its argument.
    pub fn trees(&self) -> impl Iterator<Item = &Tree> {
        let arg = match &self.how {
            How::Func { arg, .. } => Some(arg),
            _ => None,
        };
        self.results.iter().map(|r| &r.1).chain(arg)
    }

    /// The blobs and holds this change keeps itself: those its results' and its argument's roots name.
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

impl Ent {
    pub fn write<S: Sink>(&self, w: &mut W<S>) {
        match self {
            Ent::Rec { entity, comp, node } => {
                w.byte(0).var(entity.0).var(node.0);
                match comp {
                    None => w.byte(0),
                    Some(c) => w.byte(1).name(c),
                };
            }
            Ent::Revert { target, toggles } => {
                w.byte(1).var(*target);
                put_toggles(w, toggles);
            }
            Ent::Node { id, parents } => {
                w.byte(2).var(id.0).var(parents.len() as u64);
                parents.iter().for_each(|p| {
                    w.var(p.0);
                });
            }
            Ent::Declare(c) => {
                w.byte(3).name(c);
            }
            Ent::Squash { node, entity, comp } => {
                w.byte(4).var(node.0).var(entity.0).name(comp);
            }
            Ent::Expired { node, entity, comp } => {
                w.byte(5).var(node.0).var(entity.0).name(comp);
            }
            Ent::Reset => {
                w.byte(6);
            }
        }
    }

    pub fn decode(b: &[u8]) -> Dec<Ent> {
        let mut r = R::new(b);
        Ok(match r.byte()? {
            0 => {
                let entity = EntityId(r.var()?);
                let node = NodeId(r.var()?);
                let comp = match r.byte()? {
                    0 => None,
                    _ => Some(r.name()?),
                };
                Ent::Rec { entity, comp, node }
            }
            1 => {
                let target = r.var()?;
                Ent::Revert {
                    target,
                    toggles: get_toggles(&mut r)?,
                }
            }
            2 => {
                let id = NodeId(r.var()?);
                let n = r.var()?;
                Ent::Node {
                    id,
                    parents: (0..n).map(|_| r.var().map(NodeId)).collect::<Dec<_>>()?,
                }
            }
            3 => Ent::Declare(r.name()?),
            4 | 5 => {
                let tag = r.b[0];
                let node = NodeId(r.var()?);
                let entity = EntityId(r.var()?);
                let comp = r.name()?;
                if tag == 4 {
                    Ent::Squash { node, entity, comp }
                } else {
                    Ent::Expired { node, entity, comp }
                }
            }
            6 => Ent::Reset,
            _ => return Err(corrupt("a log entry")),
        })
    }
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
    own: HashMap<NodeId, std::rc::Rc<Vec<(u64, Rec)>>>,
    above: HashMap<(NodeId, NodeId), bool>,
    memo: HashMap<NodeId, Merged>,
}

fn pos_of(k: &[u8]) -> Dec<u64> {
    u64_of(&k[k.len() - 8..])
}

impl<K: Keys> Tx<'_, K> {
    pub fn ent(&self, pos: u64) -> Result<Option<Ent>> {
        self.get(&keys::log(pos))?.map(|b| Ent::decode(&b)).transpose()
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
            .ok_or_else(|| corrupt("a change the log names is missing"))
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
        let had = |t: u64| {
            old.is_some_and(|o| t == pos || o.toggles.iter().any(|x| x.0 == t) || o.results.iter().any(|x| x.0 == t))
        };
        let times: BTreeSet<u64> = std::iter::once(pos)
            .chain(r.toggles.iter().map(|t| t.0))
            .chain(r.results.iter().map(|t| t.0))
            .filter(|t| !had(*t))
            .collect();
        for t in times {
            self.put(keys::event(r.entity, r.comp.as_deref(), t), &[]);
        }
        self.put_enc(r.key(pos), r);
        self.tag_entity(r.entity);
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

    pub fn is_live(&self, p: u64) -> Result<bool> {
        self.ent_live(p, self.meta.last)
    }

    // ---------------------------------------------------------------- declarations

    pub fn decl_at(&self, c: &str, at: u64) -> Result<Option<Decl>> {
        Ok(self.decls(c)?.iter().rev().find(|d| d.0 <= at).map(|d| d.1.clone()))
    }

    pub fn decl(&self, c: &str) -> Result<Option<Decl>> {
        self.decl_at(c, u64::MAX)
    }

    pub fn retention(&self, c: &str) -> Result<Retention> {
        Ok(self.decl(c)?.map_or(Retention::Full, |d| d.retention))
    }

    pub fn version_at(&self, c: &str, at: u64) -> Result<u32> {
        Ok(self.decl_at(c, at)?.and_then(|d| d.schema).map_or(0, |s| s.version))
    }

    /// A stored value in the shape of the schema in force at `at`.
    pub fn shape(&self, c: &str, v: &Value, version: u32, at: u64) -> Result<Value> {
        let decls = self.decls(c)?;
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
        if let Some(s) = self.sums.borrow().get(&e) {
            return Ok(s.clone());
        }
        let s = std::rc::Rc::new(match self.get(&keys::sum(e))? {
            Some(b) => Sum::decode(&b)?,
            None => Sum::default(),
        });
        let mut sums = self.sums.borrow_mut();
        if sums.len() >= super::tx::MEMO {
            sums.clear();
        }
        sums.insert(e, s.clone());
        Ok(s)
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
        let mut sums = self.sums.borrow_mut();
        if sums.len() >= super::tx::MEMO {
            sums.clear();
        }
        sums.insert(e, std::rc::Rc::new(s));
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
        let sum = self.sum(e)?;
        let mut out: Vec<NodeId> = sum.nodes(c).iter().chain(&sum.dels).copied().collect();
        out.sort();
        out.dedup();
        Ok(out)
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

    /// Up to `limit` of the changes at `x` to the entity's `c` and its deletes there before `hi`, newest first.
    pub fn newest(&self, e: EntityId, c: &str, x: NodeId, hi: u64, limit: usize) -> Result<Vec<(u64, Rec)>> {
        let mut out = Vec::new();
        for (start, end) in [
            (keys::cell_at(e, c, x), keys::cell(e, c, x, hi)),
            (keys::dels_at(e, x), keys::del(e, x, hi)),
        ] {
            for (k, v) in self.scan(&start, &end, limit, true)? {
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
        const STEP: usize = 16;
        let mut dels: Vec<(u64, Rec)> = if has_dels { self.dels_at(e, x)? } else { vec![] };
        dels.retain(|(p, r)| *p < v.upto && live(*p, &r.toggles, v.at));
        let mut dels = dels.into_iter().rev().peekable();
        let start = keys::cell_at(e, c, x);
        let mut hi = keys::cell(e, c, x, v.upto);
        let mut out: Vec<(u64, Rec)> = Vec::new();
        'read: loop {
            let batch = self.scan(&start, &hi, STEP, true)?;
            for (k, b) in &batch {
                let p = pos_of(k)?;
                if dels.peek().is_some_and(|d| d.0 > p) {
                    out.push(dels.next().unwrap());
                    break 'read;
                }
                let r = Rec::decode(b)?;
                if !live(p, &r.toggles, v.at) {
                    continue;
                }
                let whole = r.path.is_empty();
                out.push((p, r));
                if whole {
                    break 'read;
                }
            }
            if batch.len() < STEP {
                out.extend(dels.next());
                break;
            }
            hi = batch.last().unwrap().0.clone();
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
            own: HashMap::new(),
            above: HashMap::new(),
            memo: HashMap::new(),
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
        let k = (n, e, Name::from(c), v.upto, v.at);
        if let Some(m) = self.values.borrow().get(&k) {
            return Ok(m.clone());
        }
        let mut cx = self.ctx(e, c, v)?;
        let m = self.value_in(&mut cx, n)?;
        let mut values = self.values.borrow_mut();
        if values.len() >= super::tx::MEMO {
            values.clear();
        }
        values.insert(k, m.clone());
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
        View::asof(self.meta.last)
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

    /// What the function of a change makes of the value before it at `pos`, as of `at`; `arg` its argument.
    #[allow(clippy::too_many_arguments)]
    fn compute(&self, node: NodeId, e: EntityId, c: &str, how: &How, arg: &Value, pos: u64, at: u64) -> Result<Value> {
        let How::Func { field, func, .. } = how else {
            unreachable!("only functions are run")
        };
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

    fn insert_rec(&mut self, pos: u64, r: Rec) -> Result<()>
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
        self.put_enc(
            keys::log(pos),
            &Ent::Rec {
                entity: e,
                comp: r.comp.clone(),
                node: r.node,
            },
        );
        self.put_rec(pos, &r, None)
    }

    /// The reverts made of the entry at `p`.
    pub fn reverts_of(&self, p: u64) -> Result<BTreeSet<u64>> {
        self.all(&keys::revs(p))?.into_iter().map(|(k, _)| pos_of(&k)).collect()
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
                self.del(keys::epos(e, p));
            }
            self.del(keys::rev(target, p));
            self.del(keys::log(p));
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
            self.del(r.key(p));
            self.del(keys::epos(r.entity, p));
            self.del(keys::log(p));
            if let Some(t) = r.expires {
                self.del(keys::expiring(t, p));
            }
            self.tag_entity(r.entity);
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

    /// Applies a plan, giving where history before it was taken away.
    pub fn apply_current(&mut self, c: &str, plan: CurrentPlan) -> Result<Option<u64>>
    where
        K: Staging,
    {
        let (kept, drop) = plan;
        let lo = drop.iter().next().copied();
        self.remove_recs(&drop)?;
        if let Some((k, whole)) = kept {
            let ver = self.version_at(c, self.meta.last)?;
            let whole = self.tree(&whole);
            self.fix(k, path(&[]), whole, ver)?;
        }
        Ok(lo)
    }

    /// The argument of a change's function.
    fn arg_of(&self, r: &Rec) -> Result<Value> {
        match &r.how {
            How::Func { arg, .. } => self.load(arg),
            _ => Ok(Value::Nil),
        }
    }

    /// Makes the change at `k` a fixed write of `whole` at `at`, with no history of reverts.
    pub fn fix(&mut self, k: u64, at: Path, whole: Tree, version: u32) -> Result<()>
    where
        K: Staging,
    {
        if let Some(old) = self.rec(k)? {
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
                let how = How::Func {
                    field: field.clone(),
                    func: func.clone(),
                    arg: self.tree(arg),
                };
                let v = self.compute(node, *entity, component, &how, arg, pos, pos)?;
                let v = self.tree(&v);
                let ver = self.version_at(component, pos)?;
                self.insert_rec(
                    pos,
                    Rec {
                        node,
                        entity: *entity,
                        comp: Some(component.clone()),
                        path: field.clone(),
                        how,
                        expires: *expires,
                        results: vec![(pos, v, ver)],
                        toggles: vec![],
                    },
                )?;
                let mut rewrites = vec![];
                if ret != Retention::Full {
                    let plan = self.current_plan(*entity, component, node)?;
                    if let Some(lo) = self.apply_current(component, plan)? {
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
                )?;
                let mut rewrites = vec![];
                for c in self.comps_of(*entity)? {
                    if self.retention(&c)? != Retention::Full {
                        let plan = self.current_plan(*entity, &c, node)?;
                        if let Some(lo) = self.apply_current(&c, plan)? {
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
                self.put_enc(
                    keys::log(pos),
                    &Ent::Revert {
                        target,
                        toggles: vec![],
                    },
                );
                self.put(keys::rev(target, pos), &[]);
                self.put(keys::epos(entity, pos), &[]);
                self.tag_entity(entity);
                Ok((self.revert(pos, target)?, vec![]))
            }
        }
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
                self.put_enc(keys::log(p), &Ent::Revert { target, toggles });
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
        if !matches!(self.ent(target)?, Some(Ent::Rec { .. } | Ent::Revert { .. })) || target >= pos {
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
                if self.ent_live(r, pos)? {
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
            for (p, _) in todo {
                let y = self.must_rec(p)?;
                if !matches!(y.how, How::Func { .. }) || !live(p, &y.toggles, pos) {
                    continue;
                }
                let v = self.compute(y.node, r.entity, &c, &y.how, &self.arg_of(&y)?, p, pos)?;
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
                    self.put_enc(
                        keys::log(*p),
                        &Ent::Revert {
                            target,
                            toggles: vec![],
                        },
                    );
                }
                _ => {}
            }
        }
        for p in ps {
            match self.ent(p)? {
                Some(Ent::Rec { .. }) => {
                    let old = self.must_rec(p)?;
                    if let How::Func { .. } = old.how {
                        let c = old.comp.clone().unwrap();
                        let v = self.compute(old.node, e, &c, &old.how, &self.arg_of(&old)?, p, p)?;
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

impl Enc for Ent {
    fn enc<S: Sink>(&self, w: &mut W<S>) {
        self.write(w);
    }
}

impl Enc for Sum {
    fn enc<S: Sink>(&self, w: &mut W<S>) {
        self.write(w);
    }
}
