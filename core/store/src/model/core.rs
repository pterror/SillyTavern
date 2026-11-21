//! The model's state: the log, each change with its results over time, and what is derived from them.
//!
//! The log is the history. Each change keeps its results, each from the position it was computed at (a revert
//! re-runs later changes and adds results from its own position), and each change and revert keeps when it was
//! live, so the store can be read as of any position. A rewrite (squash, a component keeping only its current
//! value, purge, expiry) edits the log; a purge then replays what is left.

use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};
use std::rc::Rc;
use std::sync::Arc;

use super::graph::Graph;
use super::index::CompIndex;
use crate::interface::*;
use crate::rules::{self, Facts, KeyOrd};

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

#[derive(Clone, Debug)]
pub enum How {
    Func { field: Path, func: Func, arg: Value },
    Fixed,
    Delete,
}

#[derive(Clone, Debug)]
pub struct Rec {
    pub node: NodeId,
    pub entity: EntityId,
    /// `None` for an entity's delete.
    pub comp: Option<Name>,
    pub how: How,
    pub expires: Option<Time>,
    /// (from position, value, schema version it was computed under).
    pub results: Vec<(u64, Value, u32)>,
    /// (from position, live).
    pub toggles: Vec<(u64, bool)>,
}

#[derive(Clone, Debug)]
pub enum Ent {
    Rec(Rec),
    Revert { target: u64, toggles: Vec<(u64, bool)> },
    Node { id: NodeId, parents: Vec<NodeId> },
    Declare(Name),
    Squash { node: NodeId, entity: EntityId, comp: Name },
    Expired { node: NodeId, entity: EntityId, comp: Name },
    Reset,
}

fn live(pos: u64, toggles: &[(u64, bool)], at: u64) -> bool {
    pos <= at && toggles.iter().rev().find(|t| t.0 <= at).is_none_or(|t| t.1)
}

impl Rec {
    pub fn result_at(&self, at: u64) -> Option<(&Value, u32)> {
        self.results.iter().rev().find(|r| r.0 <= at).map(|r| (&r.1, r.2))
    }
}

#[derive(Clone)]
pub struct Blob {
    pub bytes: Arc<[u8]>,
    pub until: Time,
}

#[derive(Clone)]
pub struct Hold {
    pub kind: Name,
    pub data: Value,
    pub until: Time,
    pub released: bool,
}

#[derive(Clone)]
pub struct Watch {
    pub ranges: Vec<Range>,
    pub scope: Scope,
    /// The last position its events are taken through.
    pub upto: u64,
    pub pending: Vec<Event>,
}

#[derive(Clone)]
pub struct Model {
    pub run: Rc<dyn Run>,
    pub last: u64,
    pub next_node: u64,
    pub next_entity: u64,
    pub next_hold: u64,
    pub next_watch: u64,
    pub graph: Graph,
    pub log: BTreeMap<u64, Ent>,
    pub decls: HashMap<Name, Vec<(u64, Decl)>>,
    pub cells: HashMap<(EntityId, Name), BTreeMap<NodeId, Vec<u64>>>,
    pub dels: HashMap<EntityId, BTreeMap<NodeId, Vec<u64>>>,
    pub comps_of: HashMap<EntityId, BTreeSet<Name>>,
    pub ents: BTreeSet<EntityId>,
    pub idx: HashMap<Name, CompIndex>,
    pub blobs: HashMap<Hash, Blob>,
    pub holds: BTreeMap<HoldId, Hold>,
    pub now: Time,
    pub watches: BTreeMap<WatchId, Watch>,
}

/// What one step changed: (entity, component or every one, node).
pub type Dirty = Vec<(EntityId, Option<Name>, NodeId)>;

pub fn failed(f: Fail) -> Error {
    Error::Failed(f)
}

impl Model {
    pub fn new(run: Rc<dyn Run>) -> Model {
        Model {
            run,
            last: 0,
            next_node: 1,
            next_entity: 1,
            next_hold: 1,
            next_watch: 1,
            graph: Graph::default(),
            log: BTreeMap::new(),
            decls: HashMap::new(),
            cells: HashMap::new(),
            dels: HashMap::new(),
            comps_of: HashMap::new(),
            ents: BTreeSet::new(),
            idx: HashMap::new(),
            blobs: HashMap::new(),
            holds: BTreeMap::new(),
            now: Time(0),
            watches: BTreeMap::new(),
        }
    }

    pub fn call(&self, f: &Func, args: &[Value]) -> Result<Value> {
        self.run.run(f, args).map_err(failed)
    }

    pub fn now_view(&self) -> View {
        View::asof(self.last)
    }

    // ---------------------------------------------------------------- declarations

    pub fn decl_at(&self, c: &str, at: u64) -> Option<&Decl> {
        self.decls.get(c)?.iter().rev().find(|d| d.0 <= at).map(|d| &d.1)
    }

    pub fn decl(&self, c: &str) -> Option<&Decl> {
        self.decl_at(c, u64::MAX)
    }

    pub fn retention(&self, c: &str) -> Retention {
        self.decl(c).map_or(Retention::Full, |d| d.retention)
    }

    fn version_at(&self, c: &str, at: u64) -> u32 {
        self.decl_at(c, at)
            .and_then(|d| d.schema.as_ref())
            .map_or(0, |s| s.version)
    }

    /// A stored value in the shape of the schema in force at `at`.
    pub fn shape(&self, c: &str, v: &Value, version: u32, at: u64) -> Result<Value> {
        match self.decl_at(c, at).and_then(|d| d.schema.as_ref()) {
            Some(s) if version < s.version && *v != Value::Nil => match &s.reads {
                Some(f) => self.call(f, &[v.clone(), Value::Num(version as f64)]),
                None => Ok(v.clone()),
            },
            _ => Ok(v.clone()),
        }
    }

    // ---------------------------------------------------------------- reading history

    pub fn rec(&self, p: u64) -> Option<&Rec> {
        match self.log.get(&p) {
            Some(Ent::Rec(r)) => Some(r),
            _ => None,
        }
    }

    fn ent_live(&self, p: u64, at: u64) -> bool {
        match self.log.get(&p) {
            Some(Ent::Rec(r)) => live(p, &r.toggles, at),
            Some(Ent::Revert { toggles, .. }) => live(p, toggles, at),
            _ => false,
        }
    }

    /// The live change deciding the entity's own value of `c` at `x`, if `x` has one.
    pub fn own_rec(&self, e: EntityId, c: &str, x: NodeId, v: View) -> Option<u64> {
        let key = (e, Name::from(c));
        let a = self.cells.get(&key).and_then(|m| m.get(&x));
        let d = self.dels.get(&e).and_then(|m| m.get(&x));
        let mut best: Option<u64> = None;
        for list in [a, d].into_iter().flatten() {
            for &p in list.iter().rev() {
                if p < v.upto && self.ent_live(p, v.at) {
                    if best.is_none_or(|b| p > b) {
                        best = Some(p);
                    }
                    break;
                }
            }
        }
        best
    }

    /// The entity's own value of `c` at `x` as stored: `Some(None)` where `x`'s change leaves it absent.
    pub fn own(&self, e: EntityId, c: &str, x: NodeId, v: View) -> Option<Option<(Value, u32)>> {
        let p = self.own_rec(e, c, x, v)?;
        let r = self.rec(p).unwrap();
        Some(match r.how {
            How::Delete => None,
            _ => r
                .result_at(v.at)
                .filter(|(v, _)| **v != Value::Nil)
                .map(|(v, ver)| (v.clone(), ver)),
        })
    }

    pub fn change_nodes(&self, e: EntityId, c: &str) -> BTreeSet<NodeId> {
        let mut s: BTreeSet<NodeId> = self
            .cells
            .get(&(e, Name::from(c)))
            .map(|m| m.keys().copied().collect())
            .unwrap_or_default();
        if let Some(m) = self.dels.get(&e) {
            s.extend(m.keys().copied());
        }
        s
    }

    /// The heads of the entity's `c` at `n`, by node id, with their stored values.
    pub fn heads(&self, n: NodeId, e: EntityId, c: &str, v: View) -> Vec<(NodeId, Option<(Value, u32)>)> {
        let mut cands: Vec<(NodeId, Option<(Value, u32)>)> = self
            .change_nodes(e, c)
            .into_iter()
            .filter(|&x| self.graph.is_ancestor(x, n))
            .filter_map(|x| self.own(e, c, x, v).map(|o| (x, o)))
            .collect();
        cands.sort_by_key(|(x, _)| std::cmp::Reverse(self.graph.depth(*x)));
        let mut heads: Vec<(NodeId, Option<(Value, u32)>)> = Vec::new();
        for (x, o) in cands {
            if !heads.iter().any(|(h, _)| self.graph.is_ancestor(x, *h)) {
                heads.push((x, o));
            }
        }
        heads.sort_by_key(|h| h.0);
        heads
    }

    pub fn read(&self, n: NodeId, e: EntityId, c: &str, v: View) -> Result<Got> {
        let mut sides: Vec<Value> = Vec::new();
        for (_, o) in self.heads(n, e, c, v) {
            let s = match o {
                Some((val, ver)) => self.shape(c, &val, ver, v.at)?,
                None => Value::Nil,
            };
            if !sides.contains(&s) {
                sides.push(s);
            }
        }
        Ok(match sides.len() {
            0 => Got::Absent,
            1 if sides[0] == Value::Nil => Got::Absent,
            1 => Got::One(sides.pop().unwrap()),
            _ => Got::Sides(sides),
        })
    }

    /// The entity's own value of `c` at `x` in the current shape.
    pub fn own_shaped(&self, e: EntityId, c: &str, x: NodeId) -> Result<Option<Value>> {
        let v = self.now_view();
        match self.own(e, c, x, v) {
            Some(Some((val, ver))) => Ok(Some(self.shape(c, &val, ver, v.at)?)),
            _ => Ok(None),
        }
    }

    pub fn present(&self, n: NodeId, e: EntityId, scope: Option<&Scope>, v: View) -> Result<bool> {
        for c in self.comps_of.get(&e).into_iter().flatten() {
            if scope.is_some_and(|s| !rules::covers(&s.components, c)) {
                continue;
            }
            if self.read(n, e, c, v)? != Got::Absent {
                return Ok(true);
            }
        }
        Ok(false)
    }

    pub fn components(&self, n: NodeId, e: EntityId, scope: &Scope, v: View) -> Result<Vec<(Name, Got)>> {
        let mut out = Vec::new();
        for c in self.comps_of.get(&e).into_iter().flatten() {
            if rules::covers(&scope.components, c) {
                let g = self.read(n, e, c, v)?;
                if g != Got::Absent {
                    out.push((c.clone(), g));
                }
            }
        }
        Ok(out)
    }

    pub fn matches(&self, cond: &Cond, n: NodeId, e: EntityId, scope: Option<&Scope>, v: View) -> Result<bool> {
        let mut f = ReadFacts {
            m: self,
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

    /// Whether no change has ever been made to `e`.
    pub fn fresh(&self, e: EntityId) -> bool {
        !self.ents.contains(&e)
    }

    /// Whether `e` is a row of a query at `n` through `scope`: present, in scope, and matching.
    pub fn member(&self, cond: &Cond, n: NodeId, e: EntityId, scope: &Scope, v: View) -> Result<bool> {
        Ok(self.present(n, e, Some(scope), v)?
            && self.entity_in(scope, n, e, v)?
            && self.matches(cond, n, e, Some(scope), v)?)
    }

    // ---------------------------------------------------------------- changing

    pub fn take_pos(&mut self) -> u64 {
        self.last += 1;
        self.last
    }

    fn compute(&self, node: NodeId, e: EntityId, c: &str, how: &How, pos: u64, at: u64) -> Result<Value> {
        let How::Func { field, func, arg } = how else {
            unreachable!("only functions are run")
        };
        let old = self.read(node, e, c, View { upto: pos, at })?;
        let out = if field.is_empty() {
            let args = match &old {
                Got::Absent => vec![Value::Nil, arg.clone()],
                Got::One(v) => vec![v.clone(), arg.clone()],
                Got::Sides(s) => vec![Value::Nil, arg.clone(), Value::List(s.clone().into())],
            };
            self.call(func, &args)?
        } else {
            let base = match &old {
                Got::Sides(_) => return Err(Error::Conflict),
                Got::One(v) => v.clone(),
                Got::Absent => Value::Nil,
            };
            let r = self.call(func, &[rules::field(&base, field).clone(), arg.clone()])?;
            if base == Value::Nil && r == Value::Nil {
                Value::Nil
            } else {
                rules::with_field(&base, field, r)?
            }
        };
        if rules::has_ref(&out) {
            return Err(Error::invalid("a stored value can't hold a reference"));
        }
        Ok(out)
    }

    fn insert_rec(&mut self, pos: u64, r: Rec) {
        match &r.comp {
            Some(c) => self
                .cells
                .entry((r.entity, c.clone()))
                .or_default()
                .entry(r.node)
                .or_default()
                .push(pos),
            None => self
                .dels
                .entry(r.entity)
                .or_default()
                .entry(r.node)
                .or_default()
                .push(pos),
        }
        if let Some(c) = &r.comp {
            self.comps_of.entry(r.entity).or_default().insert(c.clone());
        }
        self.ents.insert(r.entity);
        self.log.insert(pos, Ent::Rec(r));
    }

    /// Removes changes from the log with the reverts of them, keeping the maps that find them right.
    pub fn remove_recs(&mut self, ps: &BTreeSet<u64>) {
        let mut gone: BTreeSet<u64> = ps.clone();
        loop {
            let more: Vec<u64> = self
                .log
                .iter()
                .filter(|(p, e)| !gone.contains(p) && matches!(e, Ent::Revert { target, .. } if gone.contains(target)))
                .map(|(p, _)| *p)
                .collect();
            if more.is_empty() {
                break;
            }
            gone.extend(more);
        }
        for p in &gone {
            if let Some(Ent::Rec(r)) = self.log.remove(p) {
                let m = match &r.comp {
                    Some(c) => self.cells.get_mut(&(r.entity, c.clone())),
                    None => self.dels.get_mut(&r.entity),
                };
                if let Some(m) = m
                    && let Some(l) = m.get_mut(&r.node)
                {
                    l.retain(|q| q != p);
                    if l.is_empty() {
                        m.remove(&r.node);
                    }
                }
            }
        }
    }

    /// Drops every change to `c` at `x` but the one deciding its value there, which becomes fixed.
    pub fn keep_current(&mut self, e: EntityId, c: &Name, x: NodeId) {
        let Some(list) = self.cells.get(&(e, c.clone())).and_then(|m| m.get(&x)).cloned() else {
            return;
        };
        let keep = self.own_rec(e, c, x, self.now_view());
        let keep = keep.filter(|p| list.contains(p));
        let drop: BTreeSet<u64> = list.iter().copied().filter(|p| Some(*p) != keep).collect();
        self.remove_recs(&drop);
        if let Some(k) = keep {
            self.fix(k);
        }
    }

    pub fn is_live(&self, p: u64) -> bool {
        self.ent_live(p, self.last)
    }

    /// Makes the live change at `k` fixed at its current result, with no history of reverts.
    pub fn fix(&mut self, k: u64) {
        if let Some(Ent::Rec(r)) = self.log.get_mut(&k) {
            let (v, ver) = r.result_at(u64::MAX).map(|(v, ver)| (v.clone(), ver)).unwrap();
            r.how = How::Fixed;
            r.results = vec![(k, v, ver)];
            r.toggles.clear();
        }
        self.remove_recs(&self.reverts_of(k));
    }

    fn reverts_of(&self, p: u64) -> BTreeSet<u64> {
        self.log
            .iter()
            .filter(|(_, e)| matches!(e, Ent::Revert { target, .. } if *target == p))
            .map(|(q, _)| *q)
            .collect()
    }

    pub fn write(&mut self, pos: u64, node: NodeId, ch: &Change) -> Result<Dirty> {
        match ch {
            Change::Write {
                entity,
                component,
                field,
                func,
                arg,
                expires,
            } => {
                let ret = self.retention(component);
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
                    arg: arg.clone(),
                };
                let v = self.compute(node, *entity, component, &how, pos, pos)?;
                let ver = self.version_at(component, pos);
                let how = if ret == Retention::Full { how } else { How::Fixed };
                self.insert_rec(
                    pos,
                    Rec {
                        node,
                        entity: *entity,
                        comp: Some(component.clone()),
                        how,
                        expires: *expires,
                        results: vec![(pos, v, ver)],
                        toggles: vec![],
                    },
                );
                if ret != Retention::Full {
                    self.keep_current(*entity, component, node);
                }
                Ok(vec![(*entity, Some(component.clone()), node)])
            }
            Change::Delete { entity } => {
                self.insert_rec(
                    pos,
                    Rec {
                        node,
                        entity: *entity,
                        comp: None,
                        how: How::Delete,
                        expires: None,
                        results: vec![],
                        toggles: vec![],
                    },
                );
                let cs: Vec<Name> = self.comps_of.get(entity).into_iter().flatten().cloned().collect();
                for c in cs {
                    if self.retention(&c) != Retention::Full {
                        self.keep_current(*entity, &c, node);
                    }
                }
                Ok(vec![(*entity, None, node)])
            }
            Change::Revert { position } => {
                self.log.insert(
                    pos,
                    Ent::Revert {
                        target: position.0,
                        toggles: vec![],
                    },
                );
                self.revert(pos, position.0)
            }
        }
    }

    /// The change at the bottom of a chain of reverts.
    pub fn bottom(&self, mut p: u64) -> Option<u64> {
        loop {
            match self.log.get(&p)? {
                Ent::Rec(_) => return Some(p),
                Ent::Revert { target, .. } => p = *target,
                _ => return None,
            }
        }
    }

    /// Reverts the entry at `target` from `pos`, and re-runs what read what that changed.
    pub fn revert(&mut self, pos: u64, target: u64) -> Result<Dirty> {
        if !matches!(self.log.get(&target), Some(Ent::Rec(_) | Ent::Revert { .. })) || target >= pos {
            return Err(Error::invalid("only a change or a revert can be reverted"));
        }
        if !self.ent_live(target, pos) {
            return Err(Error::invalid("that is already undone"));
        }
        // An entry is live while no live revert targets it; from the new revert down, set that where it changed.
        let mut cur = target;
        loop {
            let live_now = self.ent_live(cur, pos);
            let should = !self.reverts_of(cur).iter().any(|r| self.ent_live(*r, pos));
            if live_now == should {
                break;
            }
            let next = match self.log.get_mut(&cur).unwrap() {
                Ent::Rec(r) => {
                    r.toggles.push((pos, should));
                    None
                }
                Ent::Revert { target, toggles } => {
                    toggles.push((pos, should));
                    Some(*target)
                }
                _ => unreachable!(),
            };
            match next {
                Some(t) => cur = t,
                None => break,
            }
        }
        let cur = self.bottom(target).unwrap();
        self.rerun(pos, cur)
    }

    /// Re-runs, as of `pos`, the change at `b` (when it is live again) and every live change after it that its
    /// value reaches.
    pub fn rerun(&mut self, pos: u64, b: u64) -> Result<Dirty> {
        let r = self.rec(b).unwrap().clone();
        let comps: Vec<Name> = match &r.comp {
            Some(c) => vec![c.clone()],
            None => self.comps_of.get(&r.entity).into_iter().flatten().cloned().collect(),
        };
        let mut dirty: Dirty = vec![(r.entity, r.comp.clone(), r.node)];
        for c in comps {
            let mut todo: Vec<u64> = Vec::new();
            for (x, ps) in self.cells.get(&(r.entity, c.clone())).into_iter().flatten() {
                if self.graph.is_ancestor(r.node, *x) {
                    todo.extend(ps.iter().copied().filter(|&p| p >= b));
                }
            }
            todo.sort();
            for p in todo {
                let y = self.rec(p).unwrap();
                if !matches!(y.how, How::Func { .. }) || !live(p, &y.toggles, pos) {
                    continue;
                }
                let (node, how) = (y.node, y.how.clone());
                let v = self.compute(node, r.entity, &c, &how, p, pos)?;
                let ver = self.version_at(&c, pos);
                let Some(Ent::Rec(y)) = self.log.get_mut(&p) else {
                    unreachable!()
                };
                if y.result_at(pos).map(|(o, over)| (o.clone(), over)) != Some((v.clone(), ver)) {
                    y.results.push((pos, v, ver));
                }
                dirty.push((r.entity, Some(c.clone()), node));
            }
        }
        Ok(dirty)
    }

    /// Recomputes every change's results and every revert's effect from the log alone, in position order.
    pub fn replay(&mut self) -> Result<()> {
        let ps: Vec<u64> = self.log.keys().copied().collect();
        for p in &ps {
            match self.log.get_mut(p).unwrap() {
                Ent::Rec(r) => {
                    r.toggles.clear();
                    if let How::Func { .. } = r.how {
                        r.results.clear();
                    }
                }
                Ent::Revert { toggles, .. } => toggles.clear(),
                _ => {}
            }
        }
        for p in ps {
            match self.log.get(&p).unwrap().clone() {
                Ent::Rec(r) => {
                    if let How::Func { .. } = r.how {
                        let c = r.comp.clone().unwrap();
                        let v = self.compute(r.node, r.entity, &c, &r.how, p, p)?;
                        let ver = self.version_at(&c, p);
                        let Some(Ent::Rec(y)) = self.log.get_mut(&p) else {
                            unreachable!()
                        };
                        y.results = vec![(p, v, ver)];
                    }
                }
                Ent::Revert { target, .. } => {
                    self.revert(p, target)?;
                }
                _ => {}
            }
        }
        Ok(())
    }

    pub fn rebuild_maps(&mut self) {
        self.cells.clear();
        self.dels.clear();
        self.comps_of.clear();
        self.ents.clear();
        let recs: Vec<(u64, Rec)> = self
            .log
            .iter()
            .filter_map(|(p, e)| match e {
                Ent::Rec(r) => Some((*p, r.clone())),
                _ => None,
            })
            .collect();
        for (p, r) in recs {
            self.log.remove(&p);
            self.insert_rec(p, r);
        }
    }

    // ---------------------------------------------------------------- what is derived

    /// Brings the indexes of what changed up to date, in (node, entity) order.
    pub fn derive(&mut self, mut dirty: Dirty) -> Result<()> {
        let mut cells: Vec<(NodeId, EntityId, Name)> = Vec::new();
        for (e, c, x) in dirty.drain(..) {
            match c {
                Some(c) => cells.push((x, e, c)),
                None => {
                    for c in self.comps_of.get(&e).into_iter().flatten() {
                        cells.push((x, e, c.clone()));
                    }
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

    fn derive_cell(&mut self, e: EntityId, c: &Name, x: NodeId) -> Result<()> {
        if !self.idx.contains_key(c) {
            let schema = self.decl(c).and_then(|d| d.schema.clone());
            self.idx.insert(c.clone(), CompIndex::new(schema.as_ref()));
        }
        let v = if self.graph.exists(x) {
            self.own_shaped(e, c, x)?
        } else {
            None
        };
        let run = self.run.clone();
        let call = |f: &Func, a: &[Value]| run.run(f, a).map_err(failed);
        self.idx.get_mut(c).unwrap().set_own(e, x, v.as_ref(), &call)?;
        self.derive_list(e, c, x, v.as_ref());
        Ok(())
    }

    fn derive_list(&mut self, e: EntityId, c: &Name, x: NodeId, v: Option<&Value>) {
        let Some(lists) = self.idx.get(c).and_then(|i| i.list.as_ref()) else {
            return;
        };
        let place = v
            .and_then(|v| rules::place(&lists.list, &lists.after, v))
            .map(|(k, a)| (KeyOrd(k), a));
        let old = lists.rows_of.get(&(e, x)).map(|r| (r.key.clone(), r.after));
        if old != place {
            self.idx.get_mut(c).unwrap().list.as_mut().unwrap().remove(e, x);
            if let Some((k, a)) = place {
                let h = a.and_then(|a| self.anchor_row(c, &k, a, x));
                let at_end = a.is_some() && h.is_none();
                self.idx
                    .get_mut(c)
                    .unwrap()
                    .list
                    .as_mut()
                    .unwrap()
                    .insert(e, x, k, a, h, at_end);
            }
        }
        self.mark_branch(e, c);
    }

    /// The first row in list `k` of entity `a` as it is at `x`.
    pub fn anchor_row(&self, c: &str, k: &KeyOrd, a: EntityId, x: NodeId) -> Option<super::skiplist::Handle> {
        let lists = self.idx.get(c)?.list.as_ref()?;
        let st = lists.by_key.get(k)?;
        self.heads(x, a, c, self.now_view())
            .iter()
            .filter_map(|(hn, _)| lists.rows_of.get(&(a, *hn)).filter(|r| r.key == *k).map(|r| r.h))
            .min_by_key(|h| st.skip.rank(*h))
    }

    /// Keeps the entity's flag in each of its lists: whether a read must check its rows.
    fn mark_branch(&mut self, e: EntityId, c: &Name) {
        let nodes = self.change_nodes(e, c);
        let lists = self.idx.get_mut(c).unwrap().list.as_mut().unwrap();
        for k in lists.lists_of.get(&e).into_iter().flatten() {
            let st = lists.by_key.get_mut(k).unwrap();
            let rows = &st.by_ent[&e];
            let branch = rows.keys().any(|x| *x != st.base) || nodes.iter().any(|x| *x != st.base);
            if branch {
                st.branch.insert(e);
            } else {
                st.branch.remove(&e);
            }
        }
    }

    /// Rebuilds every index of `c` from its current values; list rows are kept where their place is unchanged.
    pub fn reindex(&mut self, c: &Name) -> Result<()> {
        let schema = self.decl(c).and_then(|d| d.schema.clone());
        let mut fresh = CompIndex::new(schema.as_ref());
        let old = self.idx.remove(c);
        if let (Some(old), Some(new)) = (old.and_then(|o| o.list), fresh.list.as_mut())
            && old.list == new.list
            && old.after == new.after
        {
            *new = old;
        }
        self.idx.insert(c.clone(), fresh);
        let mut cells: Vec<(NodeId, EntityId)> = Vec::new();
        for ((e, cc), m) in &self.cells {
            if cc == c {
                cells.extend(m.keys().map(|x| (*x, *e)));
            }
        }
        if let Some(l) = self.idx[c].list.as_ref() {
            cells.extend(l.rows_of.keys().map(|(e, x)| (*x, *e)));
        }
        cells.sort();
        cells.dedup();
        for (x, e) in cells {
            self.derive_cell(e, c, x)?;
        }
        Ok(())
    }

    pub fn reindex_all(&mut self) -> Result<()> {
        let mut cs: BTreeSet<Name> = self.cells.keys().map(|(_, c)| c.clone()).collect();
        cs.extend(self.idx.keys().cloned());
        for c in cs {
            self.reindex(&c)?;
        }
        Ok(())
    }

    // ---------------------------------------------------------------- blobs and holds

    /// Deletes blobs nothing keeps, and puts holds nothing keeps on their kind's release list.
    pub fn collect(&mut self) {
        let mut named: HashSet<Hash> = HashSet::new();
        let mut held: HashSet<HoldId> = HashSet::new();
        let mut mark = |k: Kept| match k {
            Kept::Blob(h) => {
                named.insert(h);
            }
            Kept::Hold(h) => {
                held.insert(h);
            }
        };
        for e in self.log.values() {
            if let Ent::Rec(r) = e {
                for (_, v, _) in &r.results {
                    rules::kept_in(v, &mut mark);
                }
                if let How::Func { arg, .. } = &r.how {
                    rules::kept_in(arg, &mut mark);
                }
            }
        }
        let now = self.now;
        for (id, h) in &mut self.holds {
            if !h.released && !held.contains(id) && h.until <= now {
                h.released = true;
            }
        }
        for h in self.holds.values() {
            rules::kept_in(&h.data, &mut |k| {
                if let Kept::Blob(b) = k {
                    named.insert(b);
                }
            });
        }
        self.blobs.retain(|h, b| named.contains(h) || b.until > now);
    }
}

pub struct ReadFacts<'a> {
    pub m: &'a Model,
    pub n: NodeId,
    pub e: EntityId,
    pub v: View,
    pub scope: Option<&'a Scope>,
}

impl Facts for ReadFacts<'_> {
    fn entity(&self) -> EntityId {
        self.e
    }

    fn sides(&mut self, c: &str) -> Result<Vec<Value>> {
        if self.scope.is_some_and(|s| !rules::covers(&s.components, c)) {
            return Ok(vec![]);
        }
        Ok(self.m.read(self.n, self.e, c, self.v)?.sides())
    }

    fn run(&self, f: &Func, args: &[Value]) -> Result<Value> {
        self.m.call(f, args)
    }
}
