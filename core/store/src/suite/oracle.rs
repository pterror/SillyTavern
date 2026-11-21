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
use crate::rules::{self, Facts, KeyOrd};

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
    pub lists: BTreeMap<(Name, KeyOrd), Vec<(EntityId, NodeId)>>,
    pub places: BTreeMap<(Name, EntityId, NodeId), (KeyOrd, Option<EntityId>)>,
    /// Results a squash keeps although the history they were computed from is gone: per write, the squash's
    /// position and the write's results over time up to it.
    pinned: HashMap<u64, (u64, Vec<(u64, Stored)>)>,
    memo: RefCell<HashMap<(u64, u64), Result<Stored>>>,
}

/// A stored result and the schema version it was computed under.
type Stored = (Value, u32);
type Own = Option<Option<Stored>>;

impl Oracle {
    pub fn new(run: Rc<dyn Run>) -> Oracle {
        Oracle {
            run,
            nodes: BTreeMap::new(),
            log: BTreeMap::new(),
            next_entity: 1,
            now: Time(0),
            lists: BTreeMap::new(),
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
        let old = self.read(node, e, c, upto, at)?;
        if field.is_empty() {
            return self.call(
                func,
                &match old {
                    Got::Absent => vec![Value::Nil, arg.clone()],
                    Got::One(v) => vec![v, arg.clone()],
                    Got::Sides(s) => vec![Value::Nil, arg.clone(), Value::List(s.into())],
                },
            );
        }
        let base = match old {
            Got::Sides(_) => return Err(Error::Conflict),
            Got::One(v) => v,
            Got::Absent => Value::Nil,
        };
        let r = self.call(func, &[rules::field(&base, field).clone(), arg.clone()])?;
        if base == Value::Nil && r == Value::Nil {
            Ok(Value::Nil)
        } else {
            rules::with_field(&base, field, r)
        }
    }

    /// The live change deciding the entity's own value of `c` at `x`.
    fn own_pos(&self, e: EntityId, c: &str, x: NodeId, upto: u64, at: u64) -> Option<u64> {
        self.log.range(..upto).rev().find_map(|(p, o)| {
            let mine = match o {
                O::Write { node, entity, comp, .. } => *node == x && *entity == e && &**comp == c,
                O::Delete { node, entity } => *node == x && *entity == e,
                _ => false,
            };
            (mine && self.active(*p, at)).then_some(*p)
        })
    }

    pub fn own(&self, e: EntityId, c: &str, x: NodeId, upto: u64, at: u64) -> Result<Own> {
        let Some(p) = self.own_pos(e, c, x, upto, at) else {
            return Ok(None);
        };
        Ok(Some(match &self.log[&p] {
            O::Delete { .. } => None,
            _ => Some(self.result(p, at)?).filter(|(v, _)| *v != Value::Nil),
        }))
    }

    pub fn read(&self, n: NodeId, e: EntityId, c: &str, upto: u64, at: u64) -> Result<Got> {
        let anc = self.ancestors(n);
        let mut cands = Vec::new();
        for x in &anc {
            if let Some(o) = self.own(e, c, *x, upto, at)? {
                cands.push((*x, o));
            }
        }
        let heads: Vec<_> = cands
            .iter()
            .filter(|(x, _)| !cands.iter().any(|(y, _)| y != x && self.is_anc(*x, *y)))
            .cloned()
            .collect();
        let mut sides = Vec::new();
        for (_, o) in heads {
            let v = match o {
                None => Value::Nil,
                Some((v, ver)) => self.shape(c, v, ver, at)?,
            };
            if !sides.contains(&v) {
                sides.push(v);
            }
        }
        Ok(match sides.len() {
            0 => Got::Absent,
            1 if sides[0] == Value::Nil => Got::Absent,
            1 => Got::One(sides.pop().unwrap()),
            _ => Got::Sides(sides),
        })
    }

    pub fn head_nodes(&self, n: NodeId, e: EntityId, c: &str) -> Result<BTreeSet<NodeId>> {
        let at = self.last();
        let mut cands = Vec::new();
        for x in self.ancestors(n) {
            if self.own(e, c, x, at + 1, at)?.is_some() {
                cands.push(x);
            }
        }
        Ok(cands
            .iter()
            .copied()
            .filter(|x| !cands.iter().any(|y| y != x && self.is_anc(*x, *y)))
            .collect())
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
    ) -> Result<Vec<Entry>> {
        let anc = self.ancestors(n);
        let at = self.last();
        let mut out = Vec::new();
        for (p, o) in self.log.iter().rev() {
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
                        Made::Fixed
                    } else {
                        Made::Write {
                            field: field.clone(),
                            func: func.clone(),
                            arg: arg.clone(),
                        }
                    };
                    let (v, ver) = self.result(*p, at)?;
                    let v = if v == Value::Nil {
                        None
                    } else {
                        Some(self.shape(c, v, ver, at)?)
                    };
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
        let mut out = Vec::new();
        for (e, x) in self.lists.get(&(c.into(), KeyOrd(key.clone()))).into_iter().flatten() {
            if self.head_nodes(n, *e, c)?.contains(x) {
                out.push(*e);
            }
        }
        Ok(out)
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

    fn fix(&mut self, k: u64) -> Result<()> {
        let at = self.last();
        let r = self.result(k, at)?;
        if let Some(O::Write { fixed, .. }) = self.log.get_mut(&k) {
            *fixed = Some(r);
        }
        let reverts: BTreeSet<u64> = self
            .log
            .iter()
            .filter(|(_, o)| matches!(o, O::Revert { target } if *target == k))
            .map(|(p, _)| *p)
            .collect();
        self.remove(&reverts);
        Ok(())
    }

    fn keep_current(&mut self, e: EntityId, c: &str, x: NodeId) -> Result<()> {
        let at = self.last();
        let mine: Vec<u64> = self
            .log
            .iter()
            .filter(
                |(_, o)| matches!(o, O::Write { node, entity, comp, .. } if *node == x && *entity == e && &**comp == c),
            )
            .map(|(p, _)| *p)
            .collect();
        let keep = self.own_pos(e, c, x, at + 1, at).filter(|p| mine.contains(p));
        if let Some(k) = keep {
            self.fix(k)?;
        }
        self.remove(&mine.into_iter().filter(|p| Some(*p) != keep).collect());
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
                let v = self.compute(node, *entity, component, field, func, arg, pos, pos)?;
                let ver = self.version_at(component, pos);
                let fixed = (ret != Retention::Full).then(|| (v.clone(), ver));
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
                        fixed,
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
            let at = self.last();
            let mut keeps = Vec::new();
            let mut drop = BTreeSet::new();
            for (e, x) in cells {
                let mine: Vec<u64> = self
                    .log
                    .iter()
                    .filter(|(_, o)| matches!(o, O::Write { node, entity, comp, .. } if *node == x && *entity == e && &**comp == c))
                    .map(|(p, _)| *p)
                    .collect();
                let keep = self.own_pos(e, c, x, at + 1, at).filter(|p| mine.contains(p));
                if let Some(k) = keep {
                    keeps.push((k, self.result(k, at)?));
                }
                drop.extend(mine.into_iter().filter(|p| Some(*p) != keep));
            }
            for (k, r) in &keeps {
                if let Some(O::Write { fixed, .. }) = self.log.get_mut(k) {
                    *fixed = Some(r.clone());
                }
                drop.extend(
                    self.log
                        .iter()
                        .filter(|(_, o)| matches!(o, O::Revert { target } if target == k))
                        .map(|(p, _)| *p),
                );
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
            self.fix(k)?;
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
        self.remove(&gone);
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
        let at = self.last();
        let cs: BTreeSet<Name> = self
            .log
            .values()
            .filter_map(|o| match o {
                O::Declare { comp, .. } => Some(comp.clone()),
                _ => None,
            })
            .collect();
        for c in cs {
            let Some((lp, ap)) = self.list_paths(&c) else {
                self.lists.retain(|(lc, _), _| *lc != c);
                self.places.retain(|(lc, _, _), _| *lc != c);
                continue;
            };
            let mut now: BTreeMap<(NodeId, EntityId), (KeyOrd, Option<EntityId>)> = BTreeMap::new();
            for x in self.nodes.keys() {
                for e in 1..self.next_entity {
                    let e = EntityId(e);
                    if let Some(Some((v, ver))) = self.own(e, &c, *x, at + 1, at)? {
                        let v = self.shape(&c, v, ver, at)?;
                        if let Some((k, a)) = rules::place(&lp, &ap, &v) {
                            now.insert((*x, e), (KeyOrd(k), a));
                        }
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
                let new = now.get(&(x, e)).cloned();
                let old = self.places.get(&(c.clone(), e, x)).cloned();
                if new == old {
                    continue;
                }
                if let Some((k, _)) = old {
                    self.places.remove(&(c.clone(), e, x));
                    self.lists.get_mut(&(c.clone(), k)).unwrap().retain(|r| *r != (e, x));
                }
                if let Some((k, a)) = new {
                    let anchor = match a {
                        Some(a) => {
                            let heads = self.head_nodes(x, a, &c)?;
                            let seq = self.lists.get(&(c.clone(), k.clone()));
                            Some(seq.and_then(|s| s.iter().position(|(re, rx)| *re == a && heads.contains(rx))))
                        }
                        None => None,
                    };
                    let seq = self.lists.entry((c.clone(), k.clone())).or_default();
                    match anchor {
                        None => seq.insert(0, (e, x)),
                        Some(None) => seq.push((e, x)),
                        Some(Some(i)) => seq.insert(i + 1, (e, x)),
                    }
                    self.places.insert((c.clone(), e, x), (k, a));
                }
            }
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
