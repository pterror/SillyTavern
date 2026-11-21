//! The reference the random tests check a store against: the interface's rules applied the plainest way, every
//! read computed from the log alone, with no index, no kept result and no ancestry structure.
//!
//! It is given each write with the positions the store under test assigned, and keeps the whole store as a log;
//! a result is its function run again (memoised per log), a read takes the heads by walking every ancestor, a query
//! tries every entity.

use std::cell::RefCell;
use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::rc::Rc;

use crate::interface::*;
use crate::rules::{self, Facts, KeyOrd, Merged};

#[derive(Clone, Debug)]
pub enum O {
    Write {
        node: NodeId,
        entity: EntityId,
        comp: Name,
        field: Path,
        func: Func,
        arg: Value,
        expires: Option<Time>,
        fixed: Option<(Value, u32)>,
    },
    Delete {
        node: NodeId,
        entity: EntityId,
    },
    Revert {
        target: u64,
    },
    Node {
        id: NodeId,
        parents: Vec<NodeId>,
    },
    Declare {
        comp: Name,
        decl: Decl,
    },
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

#[derive(Clone)]
pub struct Oracle {
    pub run: Rc<dyn Run>,
    pub nodes: BTreeMap<NodeId, Vec<NodeId>>,
    pub log: BTreeMap<u64, O>,
    pub next_entity: u64,
    pub now: Time,
    /// Each list's rows in order, and each row's place.
    pub lists: Lists,
    /// The lists after each position that changed them.
    pub list_snaps: BTreeMap<u64, Lists>,
    pub places: BTreeMap<(Name, EntityId, NodeId), Vec<Place>>,
    /// Results a squash keeps although the history they were computed from is gone: per write, the squash's
    /// position and the write's results over time up to it.
    pinned: HashMap<u64, (u64, Vec<(u64, Stored)>)>,
    memo: RefCell<HashMap<(u64, u64), Result<Stored>>>,
}

/// A list row: the entity, the node it was placed at, and the entity it was placed after.
type Row = (EntityId, NodeId, Option<EntityId>);
/// A place in a list: the list, and the entity it goes after.
type Place = (KeyOrd, Option<EntityId>);
type Positions = BTreeSet<u64>;
type Lists = BTreeMap<(Name, KeyOrd), Vec<Row>>;
/// A stored result and the schema version it was computed under.
type Stored = (Value, u32);

impl Oracle {
    pub fn new(run: Rc<dyn Run>) -> Oracle {
        Oracle {
            run,
            nodes: BTreeMap::new(),
            log: BTreeMap::new(),
            next_entity: 1,
            now: Time(0),
            lists: BTreeMap::new(),
            list_snaps: BTreeMap::new(),
            places: BTreeMap::new(),
            pinned: HashMap::new(),
            memo: RefCell::default(),
        }
    }

    fn forget(&mut self) {
        self.memo.get_mut().clear();
    }

    pub fn last(&self) -> u64 {
        self.log.keys().next_back().copied().unwrap_or(0)
    }

    fn call(&self, f: &Func, args: &[Value]) -> Result<Value> {
        self.run.run(f, args).map_err(Error::Failed)
    }

    pub fn ancestors(&self, n: NodeId) -> BTreeSet<NodeId> {
        let mut out = BTreeSet::new();
        let mut todo = vec![n];
        while let Some(x) = todo.pop() {
            if self.nodes.contains_key(&x) && out.insert(x) {
                todo.extend(self.nodes[&x].iter().copied());
            }
        }
        out
    }

    pub fn is_anc(&self, a: NodeId, n: NodeId) -> bool {
        self.ancestors(n).contains(&a)
    }

    pub fn decl_at(&self, c: &str, at: u64) -> Option<&Decl> {
        self.log.range(..=at).rev().find_map(|(_, o)| match o {
            O::Declare { comp, decl } if &**comp == c => Some(decl),
            _ => None,
        })
    }

    pub fn decl(&self, c: &str) -> Option<&Decl> {
        self.decl_at(c, u64::MAX)
    }

    fn version_at(&self, c: &str, at: u64) -> u32 {
        self.decl_at(c, at)
            .and_then(|d| d.schema.as_ref())
            .map_or(0, |s| s.version)
    }

    fn retention(&self, c: &str) -> Retention {
        self.decl(c).map_or(Retention::Full, |d| d.retention)
    }

    pub fn list_paths(&self, c: &str) -> Option<(Path, Path)> {
        self.decl(c)?.schema.as_ref()?.indexes.iter().find_map(|i| match i {
            Index::List { list, after } => Some((list.clone(), after.clone())),
            _ => None,
        })
    }

    pub fn active(&self, p: u64, at: u64) -> bool {
        if p > at
            || !matches!(
                self.log.get(&p),
                Some(O::Write { .. } | O::Delete { .. } | O::Revert { .. })
            )
        {
            return false;
        }
        !self
            .log
            .range(..=at)
            .any(|(q, o)| matches!(o, O::Revert { target } if *target == p) && self.active(*q, at))
    }

    pub fn bottom(&self, mut p: u64) -> Option<u64> {
        loop {
            match self.log.get(&p)? {
                O::Write { .. } | O::Delete { .. } => return Some(p),
                O::Revert { target } => p = *target,
                _ => return None,
            }
        }
    }

    fn who(&self, p: u64) -> (NodeId, EntityId, Option<Name>) {
        match &self.log[&p] {
            O::Write { node, entity, comp, .. } => (*node, *entity, Some(comp.clone())),
            O::Delete { node, entity } => (*node, *entity, None),
            _ => unreachable!(),
        }
    }

    /// Whether the revert at `r` re-runs the write at `y`.
    fn reaches(&self, r: u64, y: u64) -> bool {
        let Some(b) = self.bottom(r) else { return false };
        let (bn, be, bc) = self.who(b);
        let (yn, ye, yc) = self.who(y);
        be == ye && (bc.is_none() || bc == yc) && y >= b && self.is_anc(bn, yn)
    }

    /// When the write at `y` was last computed, as of `at`.
    fn computed(&self, y: u64, at: u64) -> u64 {
        if at <= y {
            return y;
        }
        self.log
            .range(y + 1..=at)
            .filter(|(r, o)| matches!(o, O::Revert { .. }) && self.reaches(**r, y) && self.active(y, **r))
            .map(|(r, _)| *r)
            .last()
            .unwrap_or(y)
    }

    pub fn result(&self, y: u64, at: u64) -> Result<(Value, u32)> {
        let O::Write {
            node,
            entity,
            comp,
            field,
            func,
            arg,
            fixed,
            ..
        } = &self.log[&y]
        else {
            unreachable!()
        };
        if let Some(f) = fixed {
            return Ok(f.clone());
        }
        let t = self.computed(y, at);
        if let Some((upto, tl)) = self.pinned.get(&y)
            && t <= *upto
        {
            return Ok(tl.iter().rev().find(|(w, _)| *w <= at).unwrap().1.clone());
        }
        if let Some(r) = self.memo.borrow().get(&(y, t)) {
            return r.clone();
        }
        let r = self
            .compute(*node, *entity, comp, field, func, arg, y, t)
            .map(|v| (v, self.version_at(comp, t)));
        self.memo.borrow_mut().insert((y, t), r.clone());
        r
    }

    #[allow(clippy::too_many_arguments)]
    fn compute(
        &self,
        node: NodeId,
        e: EntityId,
        c: &str,
        field: &Path,
        func: &Func,
        arg: &Value,
        upto: u64,
        at: u64,
    ) -> Result<Value> {
        let old = self.value(node, e, c, upto, at)?;
        if old
            .conflicts
            .iter()
            .any(|(q, _)| rules::within(field, q) && q.len() < field.len())
        {
            return Err(Error::Conflict);
        }
        let sides = old.sides_at(field);
        let r = if sides.len() == 1 {
            self.call(func, &[sides[0].clone(), arg.clone()])?
        } else {
            self.call(func, &[Value::Nil, arg.clone(), Value::List(sides.into())])?
        };
        if field.is_empty() {
            Ok(r)
        } else if old.value == Value::Nil && r == Value::Nil {
            Ok(Value::Nil)
        } else {
            rules::with_field(&old.value, field, r)
        }
    }

    /// The live writes and deletes at `x` of the entity's `c`, before `upto`, live as of `at`, in order.
    fn own_list(&self, e: EntityId, c: &str, x: NodeId, upto: u64, at: u64) -> Vec<u64> {
        self.log
            .range(..upto)
            .filter(|(p, o)| {
                let mine = match o {
                    O::Write { node, entity, comp, .. } => *node == x && *entity == e && &**comp == c,
                    O::Delete { node, entity } => *node == x && *entity == e,
                    _ => false,
                };
                mine && self.active(**p, at)
            })
            .map(|(p, _)| *p)
            .collect()
    }

    pub fn value(&self, n: NodeId, e: EntityId, c: &str, upto: u64, at: u64) -> Result<Merged> {
        self.value_in(n, e, c, upto, at, &mut HashMap::new())
    }

    fn value_in(
        &self,
        n: NodeId,
        e: EntityId,
        c: &str,
        upto: u64,
        at: u64,
        memo: &mut HashMap<NodeId, Merged>,
    ) -> Result<Merged> {
        if let Some(m) = memo.get(&n) {
            return Ok(m.clone());
        }
        let ps = self.nodes[&n].clone();
        let mut out = match ps.len() {
            0 => Merged::absent(),
            1 => self.value_in(ps[0], e, c, upto, at, memo)?,
            _ => {
                let mut vals = Vec::new();
                for p in &ps {
                    vals.push(self.value_in(*p, e, c, upto, at, memo)?);
                }
                let ancs: Vec<BTreeSet<NodeId>> = ps.iter().map(|p| self.ancestors(*p)).collect();
                let touched: Vec<Vec<Path>> = ancs
                    .iter()
                    .map(|a| {
                        a.iter()
                            .filter(|x| !ancs.iter().all(|b| b.contains(x)))
                            .flat_map(|x| self.own_list(e, c, *x, upto, at))
                            .map(|p| self.path_of(p))
                            .collect()
                    })
                    .collect();
                rules::merge(&vals, &touched)
            }
        };
        for p in self.own_list(e, c, n, upto, at) {
            match &self.log[&p] {
                O::Delete { .. } => out = Merged::absent(),
                O::Write { field, .. } => {
                    let (v, ver) = self.result(p, at)?;
                    let v = self.shape(c, v, ver, at)?;
                    out.set(field, rules::field(&v, field).clone());
                }
                _ => unreachable!(),
            }
        }
        memo.insert(n, out.clone());
        Ok(out)
    }

    fn path_of(&self, p: u64) -> Path {
        match &self.log[&p] {
            O::Write { field, .. } => field.clone(),
            _ => path(&[]),
        }
    }

    pub fn read(&self, n: NodeId, e: EntityId, c: &str, upto: u64, at: u64) -> Result<Got> {
        Ok(self.value(n, e, c, upto, at)?.got())
    }

    /// The entity's value of `c` at `x` once per side where `x` holds rows for it: its own changes, or a merge
    /// whose value no parent has.
    pub fn row_values(&self, e: EntityId, c: &str, x: NodeId) -> Result<Vec<Value>> {
        let at = self.last();
        let mine = self.value(x, e, c, at + 1, at)?;
        let ps = &self.nodes[&x];
        let own = !self.own_list(e, c, x, at + 1, at).is_empty();
        if !own {
            if ps.len() < 2 {
                return Ok(vec![]);
            }
            for p in ps {
                if self.value(*p, e, c, at + 1, at)? == mine {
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

    fn places_of(&self, vals: &[Value], c: &str) -> Vec<(KeyOrd, Option<EntityId>)> {
        let Some((lp, ap)) = self.list_paths(c) else {
            return vec![];
        };
        let mut out = Vec::new();
        for v in vals {
            if let Some((k, a)) = rules::place(&lp, &ap, v) {
                let p = (KeyOrd(k), a);
                if !out.contains(&p) {
                    out.push(p);
                }
            }
        }
        out
    }

    /// The rows the entity shows in the lists of `c` at `n`, as (list, index in it).
    pub fn visible(&self, n: NodeId, e: EntityId, c: &str) -> Result<Vec<(KeyOrd, usize)>> {
        self.visible_in(n, e, c, self.last(), &self.lists)
    }

    fn visible_in(&self, n: NodeId, e: EntityId, c: &str, at: u64, lists: &Lists) -> Result<Vec<(KeyOrd, usize)>> {
        let vals = self.value(n, e, c, at + 1, at)?.variants();
        let anc = self.ancestors(n);
        let mut out = Vec::new();
        for (k, a) in self.places_of(&vals, c) {
            let Some(seq) = lists.get(&(c.into(), k.clone())) else {
                continue;
            };
            let cands: Vec<(usize, NodeId)> = seq
                .iter()
                .enumerate()
                .filter(|(_, r)| r.0 == e && r.2 == a && anc.contains(&r.1))
                .map(|(i, r)| (i, r.1))
                .collect();
            if let Some(i) = cands
                .iter()
                .filter(|(_, x)| !cands.iter().any(|(_, y)| y != x && self.is_anc(*x, *y)))
                .map(|(i, _)| *i)
                .min()
            {
                out.push((k, i));
            }
        }
        Ok(out)
    }

    fn shape(&self, c: &str, v: Value, ver: u32, at: u64) -> Result<Value> {
        match self.decl_at(c, at).and_then(|d| d.schema.as_ref()) {
            Some(s) if ver < s.version => match &s.reads {
                Some(f) => self.call(f, &[v, Value::Num(ver as f64)]),
                None => Ok(v),
            },
            _ => Ok(v),
        }
    }

    pub fn now_read(&self, n: NodeId, e: EntityId, c: &str) -> Result<Got> {
        let at = self.last();
        self.read(n, e, c, at + 1, at)
    }

    pub fn comps(&self, e: EntityId) -> BTreeSet<Name> {
        self.log
            .values()
            .filter_map(|o| match o {
                O::Write { entity, comp, .. } if *entity == e => Some(comp.clone()),
                _ => None,
            })
            .collect()
    }

    pub fn components(&self, n: NodeId, e: EntityId, at: u64) -> Result<Vec<(Name, Got)>> {
        let mut out = Vec::new();
        for c in self.comps(e) {
            let g = self.read(n, e, &c, at + 1, at)?;
            if g != Got::Absent {
                out.push((c, g));
            }
        }
        Ok(out)
    }

    pub fn member(&self, cond: &Cond, n: NodeId, e: EntityId, at: u64) -> Result<bool> {
        if self.components(n, e, at)?.is_empty() {
            return Ok(false);
        }
        rules::matches(cond, &mut OFacts { o: self, n, e, at })
    }

    pub fn members(&self, cond: &Cond, n: NodeId, at: u64) -> Result<BTreeSet<EntityId>> {
        let mut out = BTreeSet::new();
        for e in 1..self.next_entity {
            if self.member(cond, n, EntityId(e), at)? {
                out.insert(EntityId(e));
            }
        }
        Ok(out)
    }

    /// A query's rows as of `at`, in `order`.
    pub fn ordered(&self, cond: &Cond, order: &[Sort], n: NodeId, at: u64) -> Result<Vec<EntityId>> {
        let mut rows = Vec::new();
        for e in self.members(cond, n, at)? {
            let mut sides = |c: &str| Ok(self.read(n, e, c, at + 1, at)?.sides());
            rows.push((rules::sort_keys(order, &mut sides, &|f, a| self.call(f, a))?, e));
        }
        rows.sort_by(|a, b| rules::row_cmp(order, (&a.0, a.1), (&b.0, b.1)));
        Ok(rows.into_iter().map(|r| r.1).collect())
    }

    pub fn children(&self, n: NodeId, at: u64) -> Vec<NodeId> {
        self.log
            .range(..=at)
            .filter_map(|(_, o)| match o {
                O::Node { id, parents } if parents.contains(&n) && self.nodes.contains_key(id) => Some(*id),
                _ => None,
            })
            .collect()
    }

    pub fn history(
        &self,
        n: NodeId,
        e: EntityId,
        c: &str,
        before: Option<Position>,
        limit: usize,
        at: u64,
    ) -> Result<Vec<Entry>> {
        let anc = self.ancestors(n);
        let mut out = Vec::new();
        for (p, o) in self.log.range(..=at).rev() {
            if before.is_some_and(|b| *p >= b.0) || out.len() == limit {
                continue;
            }
            let (node, made, result) = match o {
                O::Write {
                    node,
                    entity,
                    comp,
                    field,
                    func,
                    arg,
                    fixed,
                    ..
                } if *entity == e && &**comp == c => {
                    let made = if fixed.is_some() {
                        Made::Fixed { field: field.clone() }
                    } else {
                        Made::Write {
                            field: field.clone(),
                            func: func.clone(),
                            arg: arg.clone(),
                        }
                    };
                    let (v, ver) = self.result(*p, at)?;
                    let v = Some(rules::field(&self.shape(c, v, ver, at)?, field).clone()).filter(|v| *v != Value::Nil);
                    (*node, made, v)
                }
                O::Delete { node, entity } if *entity == e => (*node, Made::Delete, None),
                _ => continue,
            };
            if anc.contains(&node) {
                out.push(Entry {
                    position: Position(*p),
                    node,
                    made,
                    result,
                    reverted: !self.active(*p, at),
                });
            }
        }
        Ok(out)
    }

    pub fn list(&self, n: NodeId, c: &str, key: &Value) -> Result<Vec<EntityId>> {
        self.list_at(n, c, key, self.last())
    }

    /// The list as of `at`: its rows as they were then, each entity shown at the rows its value then picks.
    pub fn list_at(&self, n: NodeId, c: &str, key: &Value, at: u64) -> Result<Vec<EntityId>> {
        let k = KeyOrd(key.clone());
        let empty = Lists::new();
        let lists = self.list_snaps.range(..=at).next_back().map_or(&empty, |s| s.1);
        let Some(seq) = lists.get(&(c.into(), k.clone())) else {
            return Ok(vec![]);
        };
        let mut shown = BTreeSet::new();
        let es: BTreeSet<EntityId> = seq.iter().map(|r| r.0).collect();
        for e in es {
            shown.extend(
                self.visible_in(n, e, c, at, lists)?
                    .into_iter()
                    .filter(|r| r.0 == k)
                    .map(|r| r.1),
            );
        }
        Ok(shown.into_iter().map(|i| seq[i].0).collect())
    }

    /// The log as it concerns `e`, for a failure's message.
    pub fn trace(&self, e: EntityId) -> String {
        let mut out = String::new();
        for (p, o) in &self.log {
            let mine = match o {
                O::Write { entity, .. } | O::Delete { entity, .. } => *entity == e,
                O::Revert { target } => self.bottom(*target).is_some_and(|b| self.who(b).1 == e),
                O::Squash { entity, .. } | O::Expired { entity, .. } => *entity == e,
                O::Node { .. } | O::Declare { .. } | O::Reset => true,
            };
            if mine {
                out += &format!("{p}: {o:?}\n");
            }
        }
        out
    }

    // ---------------------------------------------------------------- writes, given the store's positions

    pub fn node(&mut self, pos: Position, id: NodeId, parents: &[NodeId]) {
        self.nodes.insert(id, parents.to_vec());
        self.log.insert(
            pos.0,
            O::Node {
                id,
                parents: parents.to_vec(),
            },
        );
        if parents.len() > 1 {
            self.relist().expect("the toy functions don't fail on reads");
        }
    }

    fn remove(&mut self, ps: &BTreeSet<u64>) {
        let mut gone = ps.clone();
        loop {
            let more: Vec<u64> = self
                .log
                .iter()
                .filter(|(p, o)| !gone.contains(p) && matches!(o, O::Revert { target } if gone.contains(target)))
                .map(|(p, _)| *p)
                .collect();
            if more.is_empty() {
                break;
            }
            gone.extend(more);
        }
        for p in gone {
            self.log.remove(&p);
        }
        self.forget();
    }

    /// Makes the write at `k` fixed at `field` with `whole`, and drops the reverts of it.
    fn fix(&mut self, k: u64, at: Path, whole: Stored) {
        if let Some(O::Write { fixed, field, .. }) = self.log.get_mut(&k) {
            *fixed = Some(whole);
            *field = at;
        }
        let reverts: BTreeSet<u64> = self
            .log
            .iter()
            .filter(|(_, o)| matches!(o, O::Revert { target } if *target == k))
            .map(|(p, _)| *p)
            .collect();
        self.remove(&reverts);
    }

    /// What keeping only the current value of `c` at `x` keeps (the latest live write there, as the whole value at
    /// `x`), and what it drops.
    fn current_plan(&self, e: EntityId, c: &str, x: NodeId) -> Result<(Option<(u64, Stored)>, Positions)> {
        let at = self.last();
        let mine: Vec<u64> = self
            .log
            .iter()
            .filter(
                |(_, o)| matches!(o, O::Write { node, entity, comp, .. } if *node == x && *entity == e && &**comp == c),
            )
            .map(|(p, _)| *p)
            .collect();
        let keep = self
            .own_list(e, c, x, at + 1, at)
            .last()
            .copied()
            .filter(|p| mine.contains(p));
        let kept = match keep {
            Some(k) => {
                let v = self.value(x, e, c, at + 1, at)?;
                if !v.conflicts.is_empty() {
                    return Err(Error::Conflict);
                }
                Some((k, (v.value, self.version_at(c, at))))
            }
            None => None,
        };
        Ok((kept, mine.into_iter().filter(|p| Some(*p) != keep).collect()))
    }

    fn keep_current(&mut self, e: EntityId, c: &str, x: NodeId) -> Result<()> {
        let (kept, drop) = self.current_plan(e, c, x)?;
        if let Some((k, whole)) = kept {
            self.fix(k, path(&[]), whole);
        }
        self.remove(&drop);
        Ok(())
    }

    /// One change at `pos`; the write is the caller's to keep or drop.
    fn change(&mut self, pos: u64, node: NodeId, ch: &Change) -> Result<()> {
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
                    return Err(Error::invalid("expiry"));
                }
                self.compute(node, *entity, component, field, func, arg, pos, pos)?;
                self.log.insert(
                    pos,
                    O::Write {
                        node,
                        entity: *entity,
                        comp: component.clone(),
                        field: field.clone(),
                        func: func.clone(),
                        arg: arg.clone(),
                        expires: *expires,
                        fixed: None,
                    },
                );
                if ret != Retention::Full {
                    self.keep_current(*entity, component, node)?;
                }
                self.relist()
            }
            Change::Delete { entity } => {
                self.log.insert(pos, O::Delete { node, entity: *entity });
                for c in self.comps(*entity) {
                    if self.retention(&c) != Retention::Full {
                        self.keep_current(*entity, &c, node)?;
                    }
                }
                self.relist()
            }
            Change::Revert { position } => {
                let t = position.0;
                if !self.active(t, pos) {
                    return Err(Error::invalid("already undone"));
                }
                self.log.insert(pos, O::Revert { target: t });
                let ys: Vec<u64> = self
                    .log
                    .iter()
                    .filter(|(y, o)| {
                        matches!(o, O::Write { fixed: None, .. }) && self.reaches(pos, **y) && self.active(**y, pos)
                    })
                    .map(|(y, _)| *y)
                    .collect();
                for y in ys {
                    self.result(y, pos)?;
                }
                self.relist()
            }
        }
    }

    /// A write the store applied at `start..`, or the error the reference expects.
    pub fn apply(&mut self, start: Position, node: NodeId, changes: &[Change]) -> Result<()> {
        if !self.nodes.contains_key(&node) {
            return Err(Error::NotFound);
        }
        for ch in changes {
            match ch {
                Change::Write { entity, .. } | Change::Delete { entity } => {
                    if entity.0 == 0 || entity.0 >= self.next_entity {
                        return Err(Error::NotFound);
                    }
                }
                Change::Revert { position } => {
                    self.bottom(position.0).ok_or(Error::NotFound)?;
                }
            }
        }
        for (i, ch) in changes.iter().enumerate() {
            self.change(start.0 + i as u64, node, ch)?;
        }
        Ok(())
    }

    pub fn declare(&mut self, pos: Position, c: &str, decl: Decl) -> Result<()> {
        let old = self.decl(c).and_then(|d| d.schema.as_ref()).map_or(0, |s| s.version);
        match &decl.schema {
            Some(s) if s.version < old => return Err(Error::invalid("version")),
            None if old > 0 => return Err(Error::invalid("version")),
            _ => {}
        }
        let full = decl.retention == Retention::Full;
        let paths_before = self.list_paths(c);
        self.log.insert(pos.0, O::Declare { comp: c.into(), decl });
        self.forget();
        if !full {
            let cells: BTreeSet<(EntityId, NodeId)> = self
                .log
                .values()
                .filter_map(|o| match o {
                    O::Write { node, entity, comp, .. } if &**comp == c => Some((*entity, *node)),
                    _ => None,
                })
                .collect();
            let plans = cells
                .into_iter()
                .map(|(e, x)| self.current_plan(e, c, x))
                .collect::<Result<Vec<_>>>()?;
            let mut drop = BTreeSet::new();
            for (kept, d) in plans {
                if let Some((k, whole)) = kept {
                    self.fix(k, path(&[]), whole);
                }
                drop.extend(d);
            }
            self.remove(&drop);
        }
        if self.list_paths(c) != paths_before {
            self.lists.retain(|(lc, _), _| &**lc != c);
            self.places.retain(|(lc, _, _), _| &**lc != c);
        }
        self.relist()
    }

    pub fn squash(
        &mut self,
        pos: Position,
        node: NodeId,
        e: EntityId,
        c: &str,
        from: Position,
        to: Position,
    ) -> Result<bool> {
        let within = |p: &u64| (from.0..=to.0).contains(p);
        if self
            .log
            .iter()
            .any(|(p, o)| within(p) && matches!(o, O::Delete { node: n, entity } if *n == node && *entity == e))
        {
            return Err(Error::invalid("delete in run"));
        }
        let run: Vec<u64> = self
            .log
            .iter()
            .filter(|(p, o)| {
                within(p)
                    && matches!(o, O::Write { node: n, entity, comp, .. } if *n == node && *entity == e && &**comp == c)
            })
            .map(|(p, _)| *p)
            .collect();
        if run.len() < 2 {
            return Ok(false);
        }
        let at = self.last();
        let mut paths: Vec<Path> = run
            .iter()
            .filter(|p| self.active(**p, at))
            .map(|p| self.path_of(*p))
            .collect();
        paths.dedup();
        if paths.len() > 1 {
            return Err(Error::invalid("a run squashes when its changes write one field"));
        }
        let readers: Vec<u64> = self
            .log
            .iter()
            .filter(|(y, o)| {
                matches!(o, O::Write { node: n, entity, comp, fixed: None, .. }
                    if **y > from.0 && *entity == e && &**comp == c && self.is_anc(node, *n))
            })
            .map(|(y, _)| *y)
            .collect();
        for y in readers {
            let mut times: BTreeSet<u64> = self
                .pinned
                .get(&y)
                .map(|p| p.1.iter().map(|t| t.0).collect())
                .unwrap_or_default();
            times.insert(y);
            for (r, o) in self.log.range(y + 1..) {
                if matches!(o, O::Revert { .. }) && self.reaches(*r, y) && self.active(y, *r) {
                    times.insert(*r);
                }
            }
            let tl = times
                .into_iter()
                .map(|t| Ok((t, self.result(y, t)?)))
                .collect::<Result<Vec<_>>>()?;
            self.pinned.insert(y, (pos.0, tl));
        }
        let keep = run.iter().copied().filter(|p| self.active(*p, at)).max();
        if let Some(k) = keep {
            let whole = self.result(k, at)?;
            let at_path = self.path_of(k);
            self.fix(k, at_path, whole);
        }
        self.remove(&run.into_iter().filter(|p| Some(*p) != keep).collect());
        self.log.insert(
            pos.0,
            O::Squash {
                node,
                entity: e,
                comp: c.into(),
            },
        );
        self.relist()?;
        Ok(true)
    }

    pub fn purge(&mut self, pos: Position, what: &Purge) -> Result<()> {
        let mut gone = BTreeSet::new();
        match what {
            Purge::Change(p) => {
                if !matches!(self.log.get(&p.0), Some(O::Write { .. } | O::Delete { .. })) {
                    return Err(Error::NotFound);
                }
                gone.insert(p.0);
            }
            Purge::Entity(e) => {
                for (p, o) in &self.log {
                    match o {
                        O::Write { entity, .. } | O::Delete { entity, .. } if entity == e => {
                            gone.insert(*p);
                        }
                        O::Squash { entity, .. } | O::Expired { entity, .. } if entity == e => {
                            gone.insert(*p);
                        }
                        _ => {}
                    }
                }
            }
            Purge::Node(n) => {
                if !self.nodes.contains_key(n) {
                    return Err(Error::NotFound);
                }
                let under: BTreeSet<NodeId> = self.nodes.keys().copied().filter(|x| self.is_anc(*n, *x)).collect();
                for (p, o) in &self.log {
                    let x = match o {
                        O::Write { node, .. } | O::Delete { node, .. } => *node,
                        O::Node { id, .. } => *id,
                        O::Squash { node, .. } | O::Expired { node, .. } => *node,
                        _ => continue,
                    };
                    if under.contains(&x) {
                        gone.insert(*p);
                    }
                }
                self.nodes.retain(|x, _| !under.contains(x));
            }
        }
        let mut forgotten: BTreeSet<(EntityId, NodeId)> = BTreeSet::new();
        for p in &gone {
            if let Some(O::Write { node, entity, .. } | O::Delete { node, entity }) = self.log.get(p) {
                forgotten.insert((*entity, *node));
            }
        }
        let alive = self.nodes.clone();
        let purged_entity = match what {
            Purge::Entity(e) => Some(*e),
            _ => None,
        };
        self.remove(&gone);
        let kept: BTreeSet<(Name, EntityId, NodeId)> = self
            .log
            .values()
            .filter_map(|o| match o {
                O::Write { node, entity, comp, .. } if forgotten.contains(&(*entity, *node)) => {
                    Some((comp.clone(), *entity, *node))
                }
                _ => None,
            })
            .collect();
        let deleted: BTreeSet<(EntityId, NodeId)> = self
            .log
            .values()
            .filter_map(|o| match o {
                O::Delete { node, entity } => Some((*entity, *node)),
                _ => None,
            })
            .collect();
        for lists in self.list_snaps.values_mut() {
            for ((c, _), seq) in lists.iter_mut() {
                seq.retain(|r| {
                    let left = kept.contains(&(c.clone(), r.0, r.1)) || deleted.contains(&(r.0, r.1));
                    !(forgotten.contains(&(r.0, r.1)) && !left)
                        && alive.contains_key(&r.1)
                        && Some(r.0) != purged_entity
                });
            }
        }
        self.pinned.clear();
        let at = self.last();
        let ws: Vec<u64> = self
            .log
            .iter()
            .filter(|(_, o)| matches!(o, O::Write { fixed: None, .. }))
            .map(|(p, _)| *p)
            .collect();
        let reverts: Vec<u64> = self
            .log
            .iter()
            .filter(|(_, o)| matches!(o, O::Revert { .. }))
            .map(|(p, _)| *p)
            .collect();
        for y in ws {
            self.result(y, y)?;
            for r in &reverts {
                if *r > y && *r <= at && self.reaches(*r, y) && self.active(y, *r) {
                    self.result(y, *r)?;
                }
            }
        }
        self.log.insert(pos.0, O::Reset);
        self.relist()
    }

    pub fn expire(&mut self, first: u64, now: Time) -> Result<u64> {
        self.now = self.now.max(now);
        let due: Vec<u64> = self
            .log
            .iter()
            .filter(|(_, o)| matches!(o, O::Write { expires: Some(t), .. } if *t <= self.now))
            .map(|(p, _)| *p)
            .collect();
        for (pos, p) in (first..).zip(&due) {
            let O::Write { node, entity, comp, .. } = self.log[p].clone() else {
                unreachable!()
            };
            self.remove(&[*p].into());
            self.log.insert(pos, O::Expired { node, entity, comp });
            self.relist()?;
        }
        Ok(due.len() as u64)
    }

    /// Brings every list's rows up to date with the values, in (node, entity) order.
    fn relist(&mut self) -> Result<()> {
        let cs: BTreeSet<Name> = self
            .log
            .values()
            .filter_map(|o| match o {
                O::Declare { comp, .. } => Some(comp.clone()),
                _ => None,
            })
            .collect();
        for c in cs {
            if self.list_paths(&c).is_none() {
                self.lists.retain(|(lc, _), _| *lc != c);
                self.places.retain(|(lc, _, _), _| *lc != c);
                continue;
            }
            let mut now: BTreeMap<(NodeId, EntityId), Vec<Place>> = BTreeMap::new();
            for x in self.nodes.keys() {
                for e in 1..self.next_entity {
                    let e = EntityId(e);
                    let places = self.places_of(&self.row_values(e, &c, *x)?, &c);
                    if !places.is_empty() {
                        now.insert((*x, e), places);
                    }
                }
            }
            let mut cells: BTreeSet<(NodeId, EntityId)> = now.keys().copied().collect();
            cells.extend(
                self.places
                    .keys()
                    .filter(|(lc, _, _)| *lc == c)
                    .map(|(_, e, x)| (*x, *e)),
            );
            for (x, e) in cells {
                let new = now.get(&(x, e)).cloned().unwrap_or_default();
                let old = self.places.get(&(c.clone(), e, x)).cloned().unwrap_or_default();
                if new == old {
                    continue;
                }
                for (k, _) in &old {
                    self.lists
                        .get_mut(&(c.clone(), k.clone()))
                        .unwrap()
                        .retain(|r| (r.0, r.1) != (e, x));
                }
                self.places.remove(&(c.clone(), e, x));
                for (k, a) in &new {
                    let anchor = match a {
                        Some(a) => Some(
                            self.visible(x, *a, &c)?
                                .into_iter()
                                .filter(|r| r.0 == *k)
                                .map(|r| r.1)
                                .min(),
                        ),
                        None => None,
                    };
                    let seq = self.lists.entry((c.clone(), k.clone())).or_default();
                    match anchor {
                        None => seq.insert(0, (e, x, *a)),
                        Some(None) => seq.push((e, x, *a)),
                        Some(Some(i)) => seq.insert(i + 1, (e, x, *a)),
                    }
                    self.places.entry((c.clone(), e, x)).or_default().push((k.clone(), *a));
                }
            }
        }
        if self.list_snaps.values().next_back() != Some(&self.lists) {
            self.list_snaps.insert(self.last(), self.lists.clone());
        }
        Ok(())
    }
}

struct OFacts<'a> {
    o: &'a Oracle,
    n: NodeId,
    e: EntityId,
    at: u64,
}

impl Facts for OFacts<'_> {
    fn entity(&self) -> EntityId {
        self.e
    }

    fn sides(&mut self, c: &str) -> Result<Vec<Value>> {
        Ok(self.o.read(self.n, self.e, c, self.at + 1, self.at)?.sides())
    }

    fn run(&self, f: &Func, args: &[Value]) -> Result<Value> {
        self.o.call(f, args)
    }
}
