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
use crate::rules::{self, Facts, KeyOrd, Merged};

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
    /// Where in the component it writes; empty for the whole of it (and for a delete).
    pub path: Path,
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
    /// The last number given a row a purge left with no entity.
    pub next_anon: u64,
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
    pub config: Config,
    /// The built order indexes; built indexes of a component's values are among its `idx` rows.
    pub orders: Vec<super::index::OrderRows>,
    /// Counts queries, for when a built index was last used.
    pub tick: u64,
    /// Counts the indexes started, for building the oldest first.
    pub since: u64,
    /// What the latest query needed built.
    pub wanted: Vec<super::built::Need>,
    /// The components a declaration started making again, by name.
    pub rebuilds: BTreeMap<Name, super::index::Rebuild>,
}

/// The change a component keeping only its current value keeps at a node, with the whole value it fixes, and
/// the changes it drops.
pub type CurrentPlan = (Option<(u64, Value)>, BTreeSet<u64>);

/// What one step changed: (entity, component or every one, node).
pub type Dirty = Vec<(EntityId, Option<Name>, NodeId)>;

pub fn failed(f: Fail) -> Error {
    Error::Failed(f)
}

impl Model {
    pub fn new(run: Rc<dyn Run>, config: Config) -> Model {
        Model {
            run,
            last: 0,
            next_node: 1,
            next_entity: 1,
            next_hold: 1,
            next_watch: 1,
            next_anon: 0,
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
            config,
            orders: Vec::new(),
            tick: 0,
            since: 0,
            wanted: Vec::new(),
            rebuilds: BTreeMap::new(),
        }
    }

    /// Whether reads of `c` that use its indexes wait for a declaration's rebuild of them.
    pub fn rebuilding(&self, c: &str) -> bool {
        self.rebuilds.contains_key(c)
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

    /// The live changes at `x` to the entity's `c` (its writes and its deletes) in `v`, in position order.
    pub fn own_changes(&self, e: EntityId, c: &str, x: NodeId, v: View) -> Vec<u64> {
        let a = self.cells.get(&(e, Name::from(c))).and_then(|m| m.get(&x));
        let d = self.dels.get(&e).and_then(|m| m.get(&x));
        let mut out: Vec<u64> = [a, d]
            .into_iter()
            .flatten()
            .flatten()
            .copied()
            .filter(|p| *p < v.upto && self.ent_live(*p, v.at))
            .collect();
        out.sort();
        out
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

    /// Whether the value at `x` is made there: by a change of its own, or by a merge.
    fn decides(&self, e: EntityId, c: &str, x: NodeId, v: View) -> bool {
        self.graph.parents(x).len() > 1 || !self.own_changes(e, c, x, v).is_empty()
    }

    /// The entity's `c` at `n`: what its parents give (merged at a merge), with the node's own changes written over
    /// it in order, each at its path.
    pub fn value(&self, n: NodeId, e: EntityId, c: &str, v: View) -> Result<Merged> {
        self.value_in(n, e, c, v, &mut HashMap::new())
    }

    fn value_in(&self, n: NodeId, e: EntityId, c: &str, v: View, memo: &mut HashMap<NodeId, Merged>) -> Result<Merged> {
        if let Some(m) = memo.get(&n) {
            return Ok(m.clone());
        }
        let out = if self.decides(e, c, n, v) {
            self.compose(n, e, c, v, memo)?
        } else {
            let mut above: Vec<NodeId> = self
                .change_nodes(e, c)
                .into_iter()
                .chain(self.graph.merges().iter().copied())
                .filter(|x| *x != n && self.graph.is_ancestor(*x, n) && self.decides(e, c, *x, v))
                .collect();
            above.sort_by_key(|x| std::cmp::Reverse(self.graph.depth(*x)));
            match above.first() {
                Some(m) => self.value_in(*m, e, c, v, memo)?,
                None => Merged::absent(),
            }
        };
        memo.insert(n, out.clone());
        Ok(out)
    }

    fn compose(&self, n: NodeId, e: EntityId, c: &str, v: View, memo: &mut HashMap<NodeId, Merged>) -> Result<Merged> {
        let ps = self.graph.parents(n).to_vec();
        let mut out = match ps.len() {
            0 => Merged::absent(),
            1 => self.value_in(ps[0], e, c, v, memo)?,
            _ => {
                let vals = ps
                    .iter()
                    .map(|p| self.value_in(*p, e, c, v, memo))
                    .collect::<Result<Vec<_>>>()?;
                let shared = |x: NodeId| ps.iter().all(|q| self.graph.is_ancestor(x, *q));
                let mut touched = vec![Vec::new(); ps.len()];
                for x in self.change_nodes(e, c) {
                    if shared(x) {
                        continue;
                    }
                    for (i, p) in ps.iter().enumerate() {
                        if self.graph.is_ancestor(x, *p) {
                            for q in self.own_changes(e, c, x, v) {
                                touched[i].push(self.rec(q).unwrap().path.clone());
                            }
                        }
                    }
                }
                rules::merge(&vals, &touched)
            }
        };
        for p in self.own_changes(e, c, n, v) {
            let r = self.rec(p).unwrap();
            match r.how {
                How::Delete => out = Merged::absent(),
                _ => {
                    let (val, ver) = r.result_at(v.at).unwrap();
                    let shaped = self.shape(c, val, ver, v.at)?;
                    out.set(&r.path, rules::field(&shaped, &r.path).clone());
                }
            }
        }
        Ok(out)
    }

    pub fn read(&self, n: NodeId, e: EntityId, c: &str, v: View) -> Result<Got> {
        Ok(self.value(n, e, c, v)?.got())
    }

    /// The entity's value of `c` at `x` once per side, where `x` holds rows for it: where its own changes or a merge
    /// make a value no parent has. Empty where it holds none.
    pub fn row_values(&self, e: EntityId, c: &str, x: NodeId) -> Result<Vec<Value>> {
        let v = self.now_view();
        if !self.graph.exists(x) || !self.decides(e, c, x, v) {
            return Ok(vec![]);
        }
        let mine = self.value(x, e, c, v)?;
        let ps = self.graph.parents(x);
        if self.own_changes(e, c, x, v).is_empty() {
            for p in ps {
                if self.value(*p, e, c, v)? == mine {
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

    /// Where the entity is placed in the lists of `c` at `n`: each distinct (list, after) its sides give.
    pub fn places(&self, e: EntityId, c: &str, n: NodeId, v: View) -> Result<Vec<(KeyOrd, Option<EntityId>)>> {
        let Some(lists) = self.idx.get(c).and_then(|i| i.list.as_ref()) else {
            return Ok(vec![]);
        };
        let (lp, ap) = (&lists.list, &lists.after);
        let mut out: Vec<(KeyOrd, Option<EntityId>)> = Vec::new();
        for s in self.value(n, e, c, v)?.variants() {
            if let Some((k, a)) = rules::place(lp, ap, &s) {
                let p = (KeyOrd(k), a);
                if !out.contains(&p) {
                    out.push(p);
                }
            }
        }
        Ok(out)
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

    /// What keeping only the current value of `c` at `x` keeps: the latest live change there, made a fixed write
    /// of the whole value at `x` (none where a delete is latest), and the changes it drops.
    pub fn current_plan(&self, e: EntityId, c: &Name, x: NodeId) -> Result<CurrentPlan> {
        let Some(list) = self.cells.get(&(e, c.clone())).and_then(|m| m.get(&x)).cloned() else {
            return Ok((None, BTreeSet::new()));
        };
        let v = self.now_view();
        let keep = self
            .own_changes(e, c, x, v)
            .last()
            .copied()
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

    pub fn apply_current(&mut self, c: &Name, plan: CurrentPlan) {
        let (kept, drop) = plan;
        self.remove_recs(&drop);
        if let Some((k, whole)) = kept {
            self.fix(k, path(&[]), whole, self.version_at(c, self.last));
        }
    }

    pub fn keep_current(&mut self, e: EntityId, c: &Name, x: NodeId) -> Result<()> {
        let plan = self.current_plan(e, c, x)?;
        self.apply_current(c, plan);
        Ok(())
    }

    pub fn is_live(&self, p: u64) -> bool {
        self.ent_live(p, self.last)
    }

    /// Makes the change at `k` a fixed write of `whole` at `at`, with no history of reverts.
    pub fn fix(&mut self, k: u64, at: Path, whole: Value, version: u32) {
        if let Some(Ent::Rec(r)) = self.log.get_mut(&k) {
            r.how = How::Fixed;
            r.path = at;
            r.results = vec![(k, whole, version)];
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
                );
                if ret != Retention::Full {
                    self.keep_current(*entity, component, node)?;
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
                        path: path(&[]),
                        how: How::Delete,
                        expires: None,
                        results: vec![],
                        toggles: vec![],
                    },
                );
                let cs: Vec<Name> = self.comps_of.get(entity).into_iter().flatten().cloned().collect();
                for c in cs {
                    if self.retention(&c) != Retention::Full {
                        self.keep_current(*entity, &c, node)?;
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

    /// The nodes whose rows for the entity's `c` a change at `x` may change: `x` and every node under it that
    /// holds rows or may come to (its changes, merges, and the rows it has).
    fn reached(&self, e: EntityId, c: &Name, x: NodeId) -> Vec<NodeId> {
        let mut ns: BTreeSet<NodeId> = self.change_nodes(e, c);
        ns.extend(self.graph.merges().iter().copied());
        if let Some(ci) = self.idx.get(c) {
            ns.extend(ci.presence.get(&e).into_iter().flatten().copied());
            if let Some(l) = &ci.list {
                for st in l.by_key.values() {
                    ns.extend(st.by_ent.get(&e).into_iter().flatten().map(|r| r.0));
                }
            }
        }
        for o in &self.orders {
            ns.extend(o.nodes_of(e));
        }
        let mut out: Vec<NodeId> = ns.into_iter().filter(|y| self.graph.is_ancestor(x, *y)).collect();
        out.push(x);
        out
    }

    /// Brings the indexes of what changed up to date, in (node, entity) order.
    pub fn derive(&mut self, mut dirty: Dirty) -> Result<()> {
        let mut cells: Vec<(NodeId, EntityId, Name)> = Vec::new();
        for (e, c, x) in dirty.drain(..) {
            let cs: Vec<Name> = match c {
                Some(c) => vec![c],
                None => self.comps_of.get(&e).into_iter().flatten().cloned().collect(),
            };
            for c in cs {
                for y in self.reached(e, &c, x) {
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

    fn derive_cell(&mut self, e: EntityId, c: &Name, x: NodeId) -> Result<()> {
        if !self.idx.contains_key(c) {
            let schema = self.decl(c).and_then(|d| d.schema.clone());
            self.idx.insert(c.clone(), CompIndex::new(schema.as_ref()));
        }
        let vals = self.row_values(e, c, x)?;
        let run = self.run.clone();
        let call = |f: &Func, a: &[Value]| run.run(f, a).map_err(failed);
        self.idx.get_mut(c).unwrap().set_own(e, x, &vals, &call)?;
        self.derive_list(e, c, x, &vals);
        for k in 0..self.orders.len() {
            self.order_rows(k, e, Some(x))?;
        }
        Ok(())
    }

    fn derive_list(&mut self, e: EntityId, c: &Name, x: NodeId, vals: &[Value]) {
        let Some(lists) = self.idx.get(c).and_then(|i| i.list.as_ref()) else {
            return;
        };
        let mut places: Vec<(KeyOrd, Option<EntityId>)> = Vec::new();
        for v in vals {
            if let Some((k, a)) = rules::place(&lists.list, &lists.after, v)
                && !places.contains(&(KeyOrd(k.clone()), a))
            {
                places.push((KeyOrd(k), a));
            }
        }
        let old: Vec<(KeyOrd, Option<EntityId>)> = lists
            .rows_of
            .get(&(e, x))
            .into_iter()
            .flatten()
            .map(|r| (r.key.clone(), r.after))
            .collect();
        if old != places {
            self.idx
                .get_mut(c)
                .unwrap()
                .list
                .as_mut()
                .unwrap()
                .remove(e, x, self.last);
            for (k, a) in places {
                let h = a.and_then(|a| self.anchor_row(c, &k, a, x));
                let at_end = a.is_some() && h.is_none();
                self.idx
                    .get_mut(c)
                    .unwrap()
                    .list
                    .as_mut()
                    .unwrap()
                    .insert(e, x, k, a, h, at_end, self.last);
            }
        }
        self.mark_branch(e, c);
    }

    /// The rows of the entity in the lists of `c` it is in at `n`: for each place it has there, of its rows with
    /// that place at or above `n`, those no other such row is under, the first.
    pub fn visible(&self, c: &str, e: EntityId, n: NodeId) -> Result<Vec<(KeyOrd, super::skiplist::Handle)>> {
        let Some(lists) = self.idx.get(c).and_then(|i| i.list.as_ref()) else {
            return Ok(vec![]);
        };
        let mut out = Vec::new();
        for (k, a) in self.places(e, c, n, self.now_view())? {
            let Some(st) = lists.by_key.get(&k) else { continue };
            let cands: Vec<(NodeId, super::skiplist::Handle)> = st
                .by_ent
                .get(&e)
                .into_iter()
                .flatten()
                .copied()
                .filter(|(x, h)| {
                    self.graph.is_ancestor(*x, n)
                        && lists.rows_of[&(e, *x)]
                            .iter()
                            .any(|r| r.h == *h && r.key == k && r.after == a)
                })
                .collect();
            let top = cands
                .iter()
                .filter(|(x, _)| !cands.iter().any(|(y, _)| y != x && self.graph.is_ancestor(*x, *y)))
                .map(|(_, h)| *h)
                .min_by_key(|h| st.skip.rank(*h));
            if let Some(h) = top {
                out.push((k, h));
            }
        }
        Ok(out)
    }

    /// The first row in list `k` of entity `a` as it is at `x`.
    pub fn anchor_row(&self, c: &str, k: &KeyOrd, a: EntityId, x: NodeId) -> Option<super::skiplist::Handle> {
        let st = self.idx.get(c)?.list.as_ref()?.by_key.get(k)?;
        self.visible(c, a, x)
            .ok()?
            .into_iter()
            .filter(|(rk, _)| rk == k)
            .map(|r| r.1)
            .min_by_key(|h| st.skip.rank(*h))
    }

    /// Keeps the entity's flag in each of its lists: whether a read must check its rows.
    fn mark_branch(&mut self, e: EntityId, c: &Name) {
        let nodes = self.change_nodes(e, c);
        let lists = self.idx.get_mut(c).unwrap().list.as_mut().unwrap();
        for k in lists.lists_of.get(&e).into_iter().flatten() {
            let st = lists.by_key.get_mut(k).unwrap();
            let rows = &st.by_ent[&e];
            let branch = rows.iter().any(|r| r.0 != st.base) || nodes.iter().any(|x| *x != st.base);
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
        for r in old.iter().flat_map(|o| &o.rows) {
            if let Some(b) = &r.built
                && !fresh.rows.iter().any(|d| d.index == r.index)
            {
                let mut b = b.clone();
                if !b.current {
                    b.done = None;
                }
                let mut again = super::index::Rows::new(r.index.clone());
                again.built = Some(b);
                fresh.rows.push(again);
            }
        }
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
                cells.extend(self.dels.get(e).into_iter().flatten().map(|(x, _)| (*x, *e)));
                cells.extend(self.graph.merges().iter().map(|x| (*x, *e)));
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
        self.reorder_all()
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

impl Model {
    /// List `key` of `c` at `n` as of `v`, from the history of its rows: the rows [`Model::visible`] would pick
    /// among the rows there were then, by their index in the list then.
    pub fn list_at(&self, c: &str, key: &KeyOrd, n: NodeId, v: View) -> Result<Vec<(EntityId, usize)>> {
        let Some(lists) = self.idx.get(c).and_then(|i| i.list.as_ref()) else {
            return Ok(vec![]);
        };
        let rows = lists.rows_at(key, v.at);
        let mut shown: BTreeSet<usize> = BTreeSet::new();
        let es: BTreeSet<EntityId> = rows.iter().map(|r| r.0).filter(|e| e.0 != 0).collect();
        for e in es {
            for (k, a) in self.places(e, c, n, v)? {
                if k != *key {
                    continue;
                }
                let cands: Vec<(usize, NodeId)> = rows
                    .iter()
                    .enumerate()
                    .filter(|(_, r)| r.0 == e && r.2 == a && self.graph.is_ancestor(r.1, n))
                    .map(|(i, r)| (i, r.1))
                    .collect();
                if let Some(i) = cands
                    .iter()
                    .filter(|(_, x)| !cands.iter().any(|(_, y)| y != x && self.graph.is_ancestor(*x, *y)))
                    .map(|(i, _)| *i)
                    .min()
                {
                    shown.insert(i);
                }
            }
        }
        Ok(shown.into_iter().map(|i| (rows[i].0, i)).collect())
    }
}
