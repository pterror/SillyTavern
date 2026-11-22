//! The store as an in-memory model: every rule of the interface, with the index structures the real store keeps
//! (rows per node filtered by ancestry through depth jump pointers, counted skip lists), and no durability.
//!
//! A write runs on a copy of the state that replaces it only when every part of the write succeeded.

mod built;
mod core;
mod graph;
mod index;
mod skiplist;
mod watch;

use std::cell::RefCell;
use std::collections::{BTreeSet, HashMap, HashSet};
use std::ops::Bound;
use std::ops::Range as Span;
use std::rc::Rc;
use std::sync::Arc;

use self::built::Decls;
use self::core::{Blob, Ent, Hold, How, Model, View, Watch};
use self::index::{ListState, Rows};
use self::skiplist::Handle;
use crate::interface::*;
use crate::rules::{self, KeyOrd};

#[derive(Clone)]
pub struct ModelStore {
    m: Rc<RefCell<Model>>,
    scope: Scope,
    track: Option<Rc<RefCell<Vec<Range>>>>,
    /// The position a handle from [`Store::at`] reads as of.
    at: Option<u64>,
}

/// An ordered list as read at one node.
enum ListRead<'a> {
    /// Every visible row, in order.
    Rows(Vec<(EntityId, Handle)>),
    /// The rows of the list but `hidden` (by place in the whole list).
    Skip {
        st: &'a ListState,
        hidden: Vec<usize>,
        hidden_set: HashSet<Handle>,
    },
}

fn list_read<'a>(
    scope: &Scope,
    m: &'a Model,
    c: &str,
    key: &Value,
    n: NodeId,
    at: Option<u64>,
) -> Result<Option<ListRead<'a>>> {
    let Some(lists) = m.idx.get(c).and_then(|i| i.list.as_ref()) else {
        return Err(Error::invalid("the component has no list index"));
    };
    let Some(st) = lists.by_key.get(&KeyOrd(key.clone())) else {
        return Ok(None);
    };
    let k = KeyOrd(key.clone());
    if let Some(p) = at {
        let v = View::asof(p);
        let mut rows = Vec::new();
        for (e, i) in m.list_at(c, &k, n, v)? {
            if m.entity_in(scope, n, e, v)? {
                rows.push((e, i));
            }
        }
        return Ok(Some(ListRead::Rows(rows)));
    }
    let v = m.now_view();
    let shown = |e: EntityId| -> Result<HashSet<Handle>> {
        Ok(m.visible(c, e, n)?
            .into_iter()
            .filter(|r| r.0 == k)
            .map(|r| r.1)
            .collect())
    };
    if scope.entities.is_some() || !m.graph.is_ancestor(st.base, n) {
        let mut seen: HashMap<EntityId, HashSet<Handle>> = HashMap::new();
        let mut rows = Vec::new();
        for h in st.skip.iter() {
            let (e, _, _) = *st.skip.get(h);
            if let std::collections::hash_map::Entry::Vacant(slot) = seen.entry(e) {
                slot.insert(if m.entity_in(scope, n, e, v)? {
                    shown(e)?
                } else {
                    HashSet::new()
                });
            }
            if seen[&e].contains(&h) {
                rows.push((e, h));
            }
        }
        return Ok(Some(ListRead::Rows(rows)));
    }
    let mut hidden_set = HashSet::new();
    for e in &st.branch {
        let hs = shown(*e)?;
        for (_, h) in &st.by_ent[e] {
            if !hs.contains(h) {
                hidden_set.insert(*h);
            }
        }
    }
    let mut hidden: Vec<usize> = hidden_set.iter().map(|h| st.skip.rank(*h)).collect();
    hidden.sort();
    Ok(Some(ListRead::Skip { st, hidden, hidden_set }))
}

/// Every entry of the list at `n`, as `scope` reads it.
fn list_all(m: &Model, scope: &Scope, n: NodeId, c: &str, key: &Value) -> Result<Vec<EntityId>> {
    Ok(match list_read(scope, m, c, key, n, None)? {
        None => vec![],
        Some(ListRead::Rows(rows)) => rows.iter().map(|r| r.0).collect(),
        Some(ListRead::Skip { st, hidden_set, .. }) => st
            .skip
            .iter()
            .filter(|h| !hidden_set.contains(h))
            .map(|h| st.skip.get(h).0)
            .collect(),
    })
}

/// Runs one step that takes a position, telling each live watch what it changed.
fn step<T>(m: &mut Model, f: impl FnOnce(&mut Model) -> Result<T>) -> Result<T> {
    let before = m.snap();
    let t = f(m)?;
    let pos = m.last;
    m.emit(before, pos);
    Ok(t)
}

impl ModelStore {
    /// A handle on a new, empty store reaching everything.
    pub fn new(run: Rc<dyn Run>) -> ModelStore {
        ModelStore::with(run, Config::default())
    }

    pub fn with(run: Rc<dyn Run>, config: Config) -> ModelStore {
        ModelStore {
            m: Rc::new(RefCell::new(Model::new(run, config))),
            scope: Scope::all(),
            track: None,
            at: None,
        }
    }

    fn need(&self, r: Rights) -> Result<()> {
        if self.scope.rights.has(r) && (self.at.is_none() || r == Rights::READ) {
            Ok(())
        } else {
            Err(Error::Denied)
        }
    }

    fn node_in(&self, m: &Model, n: NodeId) -> bool {
        m.graph.exists(n)
            && self.at.is_none_or(|p| m.graph.made(n) <= p)
            && match &self.scope.nodes {
                None => true,
                Some(roots) => roots.iter().any(|r| m.graph.is_ancestor(*r, n)),
            }
    }

    fn view(&self, m: &Model) -> View {
        View::asof(self.at.unwrap_or(m.last))
    }

    fn at_node(&self, m: &Model, n: NodeId) -> Result<()> {
        if self.node_in(m, n) {
            Ok(())
        } else {
            Err(Error::NotFound)
        }
    }

    fn comp_in(&self, c: &str) -> Result<()> {
        if rules::covers(&self.scope.components, c) {
            Ok(())
        } else {
            Err(Error::NotFound)
        }
    }

    fn cond_in(&self, cond: &Cond) -> Result<()> {
        let mut ns = Vec::new();
        rules::names(cond, &mut ns);
        ns.iter().try_for_each(|c| self.comp_in(c))
    }

    /// Whether this handle reaches `e` at `n` to write it.
    fn writable(&self, m: &Model, n: NodeId, e: EntityId) -> Result<()> {
        if e.0 == 0 || e.0 >= m.next_entity {
            return Err(Error::NotFound);
        }
        if m.fresh(e) || m.entity_in(&self.scope, n, e, m.now_view())? {
            Ok(())
        } else {
            Err(Error::NotFound)
        }
    }

    fn track(&self, r: Range) {
        if let Some(t) = &self.track {
            let mut t = t.borrow_mut();
            if !t.contains(&r) {
                t.push(r);
            }
        }
    }

    /// Runs `f` on a copy of the state, kept only when it succeeds.
    fn transact<T>(&self, f: impl FnOnce(&mut Model) -> Result<T>) -> Result<T> {
        let mut m = self.m.borrow_mut();
        let saved = m.clone();
        match f(&mut m) {
            Ok(t) => Ok(t),
            Err(e) => {
                *m = saved;
                Err(e)
            }
        }
    }

    fn whole(&self) -> bool {
        self.scope.nodes.is_none() && self.scope.components.is_none() && self.scope.entities.is_none()
    }

    /// Up to `want` entities in `order` after the row `after`, read off the index that serves the order: each
    /// entity at the row whose key is its own at `n` (filtered by ancestry, then checked).
    #[allow(clippy::too_many_arguments)]
    fn walk(
        &self,
        m: &Model,
        index: &Index,
        order: &[Sort],
        n: NodeId,
        after: Option<&(Vec<Value>, EntityId)>,
        want: usize,
        keys_of: &dyn Fn(EntityId) -> Result<Vec<Value>>,
        keep: &dyn Fn(EntityId) -> Result<bool>,
    ) -> Result<Vec<(Vec<Value>, EntityId)>> {
        if let Index::Order(o) = index {
            let rows = m
                .orders
                .iter()
                .find(|r| r.order == *o && r.built.current)
                .expect("a served order is current");
            let from = after.map(|a| rows.key(a.0.clone()));
            let mut out = Vec::new();
            let mut seen = HashSet::new();
            for (sk, e, x) in rows.walk(from.as_ref()) {
                if out.len() == want {
                    break;
                }
                if seen.contains(&e) || !m.graph.is_ancestor(x, n) {
                    continue;
                }
                let mine = keys_of(e)?;
                if rows.key(mine.clone()) != *sk
                    || after.is_some_and(|(ak, ae)| rules::row_cmp(order, (&mine, e), (ak, *ae)).is_le())
                {
                    continue;
                }
                seen.insert(e);
                if keep(e)? {
                    out.push((mine, e));
                }
            }
            return Ok(out);
        }
        let c = &order[0].field.component;
        let Some(rows) = m
            .idx
            .get(c)
            .and_then(|ci| ci.rows.iter().find(|r| r.index == *index && r.current()))
        else {
            return Ok(vec![]);
        };
        let composite = matches!(index, Index::Composite(_));
        let lead = |k: &Value| -> Vec<Value> {
            match k {
                Value::List(l) if composite => l[..order.len()].to_vec(),
                k => vec![k.clone()],
            }
        };
        let from = match after {
            Some(a) if !composite => Some(a.0[0].clone()),
            Some(a) if !order[0].desc => Some(Value::List(a.0.clone().into())),
            _ => None,
        };
        let bound = from.as_ref().map_or(Bound::Unbounded, Bound::Included);
        let it: Box<dyn Iterator<Item = (Value, EntityId, NodeId)>> = if order[0].desc {
            Box::new(rows.scan_keys_down(bound))
        } else {
            Box::new(rows.scan_keys(bound))
        };
        let mut out: Vec<(Vec<Value>, EntityId)> = Vec::new();
        let mut seen = HashSet::new();
        let mut group: Vec<(Vec<Value>, EntityId)> = Vec::new();
        let mut group_key: Option<Vec<Value>> = None;
        let flush = |group: &mut Vec<(Vec<Value>, EntityId)>, out: &mut Vec<(Vec<Value>, EntityId)>| {
            group.sort_by_key(|g| g.1);
            out.append(group);
        };
        for (k, e, x) in it {
            let lk = lead(&k);
            if group_key.as_ref().is_some_and(|g| *g != lk) {
                flush(&mut group, &mut out);
                if out.len() >= want {
                    break;
                }
            }
            group_key = Some(lk.clone());
            if seen.contains(&e) || !m.graph.is_ancestor(x, n) {
                continue;
            }
            let mine = keys_of(e)?;
            if mine != lk {
                continue;
            }
            if after.is_some_and(|(ak, ae)| rules::row_cmp(order, (&mine, e), (ak, *ae)).is_le()) {
                continue;
            }
            seen.insert(e);
            if keep(e)? {
                group.push((mine, e));
            }
        }
        flush(&mut group, &mut out);
        out.truncate(want);
        Ok(out)
    }

    /// Entities that may match `cond` at `n`, from the indexes alone; `None` where they can't say.
    fn candidates(&self, m: &Model, cond: &Cond, n: NodeId) -> Option<BTreeSet<EntityId>> {
        let above = |x: NodeId| m.graph.is_ancestor(x, n);
        let rows_for = |f: &Field| -> Option<(&Rows, bool)> {
            let ci = m.idx.get(&f.component)?;
            ci.rows.iter().filter(|r| r.current()).find_map(|r| match &r.index {
                Index::Ordered(k) if *k == f.key => Some((r, false)),
                Index::Composite(ks) if ks.first() == Some(&f.key) => Some((r, true)),
                _ => None,
            })
        };
        let first = |k: &Value| match k {
            Value::List(l) => l.first().cloned().unwrap_or(Value::Nil),
            _ => Value::Nil,
        };
        let eq = |rows: &Rows, composite: bool, v: &Value, out: &mut BTreeSet<EntityId>| {
            let same = |k: &Value| {
                if composite {
                    rules::key_cmp(&first(k), v).is_eq()
                } else {
                    rules::key_cmp(k, v).is_eq()
                }
            };
            let from = if composite {
                Value::List(vec![v.clone()].into())
            } else {
                v.clone()
            };
            out.extend(
                rows.scan(Bound::Included(&from), same)
                    .filter(|(_, x)| above(*x))
                    .map(|(e, _)| e),
            );
        };
        let same_kind = |a: &Value, b: &Value| std::mem::discriminant(a) == std::mem::discriminant(b);
        let by_key = |c: &str, idx: &Index| m.idx.get(c)?.rows.iter().find(|r| r.index == *idx && r.current());
        Some(match cond {
            Cond::Has(c) => {
                let Some(ci) = m.idx.get(c) else {
                    return Some(BTreeSet::new());
                };
                ci.presence
                    .iter()
                    .filter(|(_, xs)| xs.iter().any(|x| above(*x)))
                    .map(|(e, _)| *e)
                    .collect()
            }
            Cond::Is(e) => [*e].into(),
            Cond::Eq(f, v) => {
                let (rows, comp) = rows_for(f)?;
                let mut out = BTreeSet::new();
                eq(rows, comp, v, &mut out);
                out
            }
            Cond::In(f, vs) => {
                let (rows, comp) = rows_for(f)?;
                let mut out = BTreeSet::new();
                vs.iter().for_each(|v| eq(rows, comp, v, &mut out));
                out
            }
            Cond::Cmp(f, op, v) => {
                let (rows, comp) = rows_for(f)?;
                if comp {
                    rows.scan(Bound::Unbounded, |_| true)
                        .filter(|(_, x)| above(*x))
                        .map(|(e, _)| e)
                        .collect()
                } else {
                    let kind = |k: &Value| same_kind(k, v);
                    let it: Box<dyn Iterator<Item = (EntityId, NodeId)>> = match op {
                        Ordering::Gt | Ordering::Ge => Box::new(rows.scan(Bound::Included(v), kind)),
                        Ordering::Lt | Ordering::Le => Box::new(rows.scan_down(Bound::Included(v), kind)),
                    };
                    it.filter(|(_, x)| above(*x)).map(|(e, _)| e).collect()
                }
            }
            Cond::To(f, id) => {
                let rows = by_key(&f.component, &Index::Relation(f.key.clone()))?;
                let v = id.value();
                rows.scan(Bound::Included(&v), |k| rules::key_cmp(k, &v).is_eq())
                    .filter(|(_, x)| above(*x))
                    .map(|(e, _)| e)
                    .collect()
            }
            Cond::Words(f, text) => {
                let rows = by_key(&f.component, &Index::Text(f.key.clone()))?;
                match rules::words(text).into_iter().next() {
                    Some(w) => {
                        let v = Value::Str(w.into());
                        rows.scan(Bound::Included(&v), |k| rules::key_cmp(k, &v).is_eq())
                            .filter(|(_, x)| above(*x))
                            .map(|(e, _)| e)
                            .collect()
                    }
                    None => return self.candidates(m, &Cond::Has(f.component.clone()), n),
                }
            }
            Cond::All(cs) => {
                let mut acc: Option<BTreeSet<EntityId>> = None;
                for c in cs {
                    if let Some(s) = self.candidates(m, c, n) {
                        acc = Some(match acc {
                            None => s,
                            Some(a) => a.intersection(&s).copied().collect(),
                        });
                    }
                }
                acc?
            }
            Cond::Any(cs) => {
                let mut acc = BTreeSet::new();
                for c in cs {
                    acc.extend(self.candidates(m, c, n)?);
                }
                acc
            }
            Cond::Op { component, func, arg } => {
                let rows = by_key(
                    component,
                    &Index::Ordered(Key::Op {
                        func: func.clone(),
                        arg: arg.clone(),
                    }),
                )?;
                let yes = Value::Bool(true);
                rows.scan(Bound::Included(&yes), |k| rules::key_cmp(k, &yes).is_eq())
                    .filter(|(_, x)| above(*x))
                    .map(|(e, _)| e)
                    .collect()
            }
            Cond::Not(_) => return None,
        })
    }
}

impl Store for ModelStore {
    fn scope(&self) -> &Scope {
        &self.scope
    }

    fn narrow(&self, n: Narrow) -> Result<ModelStore> {
        let m = self.m.borrow();
        let mut s = self.scope.clone();
        if let Some(nodes) = n.nodes {
            for x in &nodes {
                self.at_node(&m, *x)?;
            }
            s.nodes = Some(nodes);
        }
        if let Some(cs) = n.components {
            if !cs.iter().all(|c| rules::covers(&self.scope.components, c)) {
                return Err(Error::Denied);
            }
            s.components = Some(cs);
        }
        if let Some(c) = n.entities {
            self.cond_in(&c).map_err(|_| Error::Denied)?;
            s.entities = Some(match s.entities {
                None => c,
                Some(old) => Cond::All(vec![old, c]),
            });
        }
        if let Some(r) = n.rights {
            if !self.scope.rights.has(r) {
                return Err(Error::Denied);
            }
            s.rights = r;
        }
        Ok(ModelStore {
            m: self.m.clone(),
            scope: s,
            track: None,
            at: self.at,
        })
    }

    fn position(&self) -> Position {
        Position(self.at.unwrap_or(self.m.borrow().last))
    }

    fn at(&self, position: Position) -> Result<ModelStore> {
        let last = self.position().0;
        if position.0 > last {
            return Err(Error::invalid(
                "a store can't be read as of a position it hasn't reached",
            ));
        }
        Ok(ModelStore {
            m: self.m.clone(),
            scope: self.scope.clone(),
            track: None,
            at: Some(position.0),
        })
    }

    fn node(&self, parents: &[NodeId]) -> Result<NodeId> {
        self.need(Rights::WRITE)?;
        if parents.is_empty() && self.scope.nodes.is_some() {
            return Err(Error::Denied);
        }
        {
            let m = self.m.borrow();
            for (i, p) in parents.iter().enumerate() {
                self.at_node(&m, *p)?;
                if parents[..i].contains(p) {
                    return Err(Error::invalid("a parent is named twice"));
                }
            }
        }
        self.transact(|m| {
            step(m, |m| {
                let pos = m.take_pos();
                let id = NodeId(m.next_node);
                m.next_node += 1;
                m.graph.add(id, parents, pos);
                m.log.insert(
                    pos,
                    Ent::Node {
                        id,
                        parents: parents.to_vec(),
                    },
                );
                if parents.len() > 1 {
                    let ents: Vec<EntityId> = m.ents.iter().copied().collect();
                    m.derive(ents.into_iter().map(|e| (e, None, id)).collect())?;
                }
                Ok(id)
            })
        })
    }

    fn parents(&self, node: NodeId) -> Result<Vec<NodeId>> {
        self.need(Rights::READ)?;
        let m = self.m.borrow();
        self.at_node(&m, node)?;
        Ok(m.graph
            .parents(node)
            .iter()
            .copied()
            .filter(|p| self.node_in(&m, *p))
            .collect())
    }

    fn children(&self, node: NodeId, after: Option<NodeId>, limit: usize) -> Result<Vec<NodeId>> {
        self.need(Rights::READ)?;
        let m = self.m.borrow();
        self.at_node(&m, node)?;
        self.track(Range::Children { node });
        let cs: Vec<NodeId> = m
            .graph
            .children(node)
            .iter()
            .copied()
            .filter(|c| self.node_in(&m, *c))
            .collect();
        let from = match after {
            None => 0,
            Some(a) => cs.iter().position(|c| *c == a).ok_or(Error::NotFound)? + 1,
        };
        Ok(cs[from..].iter().take(limit).copied().collect())
    }

    fn entity(&self) -> Result<EntityId> {
        self.need(Rights::WRITE)?;
        let mut m = self.m.borrow_mut();
        let e = EntityId(m.next_entity);
        m.next_entity += 1;
        Ok(e)
    }

    fn declare(&self, component: &str, decl: Decl) -> Result<Position> {
        self.need(Rights::DECLARE)?;
        self.comp_in(component)?;
        let c: Name = component.into();
        {
            let m = self.m.borrow();
            let old = m
                .decl(component)
                .and_then(|d| d.schema.as_ref())
                .map_or(0, |s| s.version);
            if let Some(s) = &decl.schema {
                if s.version < old {
                    return Err(Error::invalid("a schema's version can't go down"));
                }
                if s.indexes.iter().filter(|i| matches!(i, Index::List { .. })).count() > 1 {
                    return Err(Error::invalid("a component has at most one list index"));
                }
            } else if old > 0 {
                return Err(Error::invalid("a schema can't be taken away"));
            }
        }
        self.transact(|m| {
            step(m, |m| {
                if rules::rebuilds(m.decl(&c), &decl) && m.cells.keys().any(|(_, cc)| *cc == c) {
                    m.since += 1;
                    let r = index::Rebuild {
                        since: m.since,
                        done: None,
                    };
                    m.rebuilds.insert(c.clone(), r);
                }
                let pos = m.take_pos();
                let full = decl.retention == Retention::Full;
                m.decls.entry(c.clone()).or_default().push((pos, decl));
                m.log.insert(pos, Ent::Declare(c.clone()));
                if !full {
                    let cells: Vec<(EntityId, NodeId)> = m
                        .cells
                        .iter()
                        .filter(|((_, cc), _)| *cc == c)
                        .flat_map(|((e, _), xs)| xs.keys().map(|x| (*e, *x)))
                        .collect();
                    let plans = cells
                        .iter()
                        .map(|(e, x)| m.current_plan(*e, &c, *x))
                        .collect::<Result<Vec<_>>>()?;
                    for plan in plans {
                        m.apply_current(&c, plan);
                    }
                }
                m.reindex(&c)?;
                m.collect();
                Ok(Position(pos))
            })
        })
    }

    fn apply(&self, node: NodeId, changes: Vec<Change>) -> Result<Span<Position>> {
        self.need(Rights::WRITE)?;
        {
            let m = self.m.borrow();
            self.at_node(&m, node)?;
            for ch in &changes {
                match ch {
                    Change::Write { entity, component, .. } => {
                        self.comp_in(component)?;
                        self.writable(&m, node, *entity)?;
                    }
                    Change::Delete { entity } => {
                        if self.scope.components.is_some() {
                            return Err(Error::Denied);
                        }
                        self.writable(&m, node, *entity)?;
                    }
                    Change::Revert { position } => {
                        let b = m.bottom(position.0).ok_or(Error::NotFound)?;
                        let r = m.rec(b).unwrap();
                        self.at_node(&m, r.node)?;
                        match &r.comp {
                            Some(c) => self.comp_in(c)?,
                            None if self.scope.components.is_some() => return Err(Error::Denied),
                            None => {}
                        }
                        self.writable(&m, r.node, r.entity)?;
                    }
                }
            }
        }
        self.transact(|m| {
            let start = m.last + 1;
            for ch in &changes {
                step(m, |m| {
                    let pos = m.take_pos();
                    let dirty = m.write(pos, node, ch)?;
                    m.derive(dirty)
                })?;
            }
            m.collect();
            m.keep_space();
            Ok(Position(start)..Position(m.last + 1))
        })
    }

    fn squash(
        &self,
        node: NodeId,
        entity: EntityId,
        component: &str,
        from: Position,
        to: Position,
    ) -> Result<Option<Position>> {
        self.need(Rights::REWRITE)?;
        self.comp_in(component)?;
        {
            let m = self.m.borrow();
            self.at_node(&m, node)?;
            self.writable(&m, node, entity)?;
        }
        let c: Name = component.into();
        self.transact(|m| {
            let within = |p: &u64| (from.0..=to.0).contains(p);
            if m.dels
                .get(&entity)
                .and_then(|d| d.get(&node))
                .is_some_and(|ps| ps.iter().any(within))
            {
                return Err(Error::invalid("a delete of the entity lies in the run"));
            }
            let run: Vec<u64> = m
                .cells
                .get(&(entity, c.clone()))
                .and_then(|x| x.get(&node))
                .map(|ps| ps.iter().copied().filter(within).collect())
                .unwrap_or_default();
            if run.len() < 2 {
                return Ok(None);
            }
            step(m, |m| {
                let keep = run.iter().copied().filter(|p| m.is_live(*p)).max();
                let mut paths: Vec<Path> = run
                    .iter()
                    .filter(|p| m.is_live(**p))
                    .map(|p| m.rec(*p).unwrap().path.clone())
                    .collect();
                paths.dedup();
                if paths.len() > 1 {
                    return Err(Error::invalid("a run squashes when its changes write one field"));
                }
                let fixed = keep.map(|k| {
                    let r = m.rec(k).unwrap();
                    let (whole, ver) = r.result_at(u64::MAX).unwrap();
                    (k, r.path.clone(), whole.clone(), ver)
                });
                let drop: BTreeSet<u64> = run.iter().copied().filter(|p| Some(*p) != keep).collect();
                m.remove_recs(&drop);
                if let Some((k, at, whole, ver)) = fixed {
                    m.fix(k, at, whole, ver);
                }
                let pos = m.take_pos();
                m.log.insert(
                    pos,
                    Ent::Squash {
                        node,
                        entity,
                        comp: c.clone(),
                    },
                );
                m.derive(vec![(entity, Some(c.clone()), node)])?;
                m.collect();
                Ok(Some(Position(pos)))
            })
        })
    }

    fn purge(&self, what: Purge) -> Result<Position> {
        self.need(Rights::REWRITE)?;
        let m0 = self.m.borrow();
        let mut gone_recs: BTreeSet<u64> = BTreeSet::new();
        let mut gone_node = None;
        match &what {
            Purge::Change(p) => {
                let r = m0.rec(p.0).ok_or(Error::NotFound)?;
                self.at_node(&m0, r.node)?;
                match &r.comp {
                    Some(c) => self.comp_in(c)?,
                    None if self.scope.components.is_some() => return Err(Error::Denied),
                    None => {}
                }
                self.writable(&m0, r.node, r.entity)?;
                gone_recs.insert(p.0);
            }
            Purge::Entity(e) => {
                for (p, ent) in &m0.log {
                    if let Ent::Rec(r) = ent {
                        let comp_ok = match &r.comp {
                            Some(c) => rules::covers(&self.scope.components, c),
                            None => self.scope.components.is_none(),
                        };
                        if r.entity == *e && comp_ok && self.node_in(&m0, r.node) {
                            gone_recs.insert(*p);
                        }
                    }
                }
            }
            Purge::Node(n) => {
                self.at_node(&m0, *n)?;
                gone_node = Some(*n);
            }
        }
        drop(m0);
        self.transact(|m| {
            let mut markers: Vec<u64> = Vec::new();
            let mut gone_nodes: HashSet<NodeId> = HashSet::new();
            let mut forgotten: HashSet<(EntityId, NodeId)> = HashSet::new();
            if let Purge::Entity(e) = &what {
                for ci in m.idx.values() {
                    for (_, _, op) in ci.list.iter().flat_map(|l| &l.ops) {
                        let (index::ListOp::Insert { row, .. } | index::ListOp::Remove { row }) = op;
                        if row.0 == *e && self.node_in(m, row.1) {
                            forgotten.insert((row.0, row.1));
                        }
                    }
                }
            }
            if let Some(n) = gone_node {
                let nodes: HashSet<NodeId> = m.graph.under(n).into_iter().collect();
                gone_nodes = nodes.clone();
                for (p, ent) in &m.log {
                    match ent {
                        Ent::Rec(r) if nodes.contains(&r.node) => {
                            gone_recs.insert(*p);
                        }
                        Ent::Node { id, .. } if nodes.contains(id) => markers.push(*p),
                        Ent::Squash { node, .. } | Ent::Expired { node, .. } if nodes.contains(node) => {
                            markers.push(*p)
                        }
                        _ => {}
                    }
                }
                m.graph.remove_under(n);
            }
            if let Purge::Entity(e) = &what {
                for (p, ent) in &m.log {
                    if let Ent::Squash { entity, node, .. } | Ent::Expired { entity, node, .. } = ent
                        && entity == e
                        && self.node_in(m, *node)
                    {
                        markers.push(*p);
                    }
                }
            }
            forgotten.extend(gone_recs.iter().filter_map(|p| m.rec(*p)).map(|r| (r.entity, r.node)));
            m.remove_recs(&gone_recs);
            for p in markers {
                m.log.remove(&p);
            }
            m.rebuild_maps();
            m.replay()?;
            let pos = m.take_pos();
            m.log.insert(pos, Ent::Reset);
            m.reindex_all()?;
            let mut next = m.next_anon;
            let comps: Vec<Name> = m.idx.keys().cloned().collect();
            for c in comps {
                let left: HashSet<(EntityId, NodeId)> = forgotten
                    .iter()
                    .copied()
                    .filter(|(e, x)| m.change_nodes(*e, &c).contains(x))
                    .collect();
                if let Some(l) = &mut m.idx.get_mut(&c).unwrap().list {
                    let gone =
                        |e, x| (forgotten.contains(&(e, x)) && !left.contains(&(e, x))) || gone_nodes.contains(&x);
                    l.forget(gone, pos, &mut next);
                }
            }
            m.next_anon = next;
            m.reset(pos);
            m.collect();
            Ok(Position(pos))
        })
    }

    fn expire(&self, now: Time) -> Result<Option<Span<Position>>> {
        if !self.whole() || self.scope.rights != Rights::ALL {
            return Err(Error::Denied);
        }
        self.transact(|m| {
            m.now = m.now.max(now);
            let due: Vec<(u64, NodeId, EntityId, Name)> = m
                .log
                .iter()
                .filter_map(|(p, e)| match e {
                    Ent::Rec(r) if r.expires.is_some_and(|t| t <= m.now) => {
                        Some((*p, r.node, r.entity, r.comp.clone().unwrap()))
                    }
                    _ => None,
                })
                .collect();
            let start = m.last + 1;
            for (p, node, entity, comp) in due {
                step(m, |m| {
                    m.remove_recs(&[p].into());
                    let pos = m.take_pos();
                    m.log.insert(
                        pos,
                        Ent::Expired {
                            node,
                            entity,
                            comp: comp.clone(),
                        },
                    );
                    m.derive(vec![(entity, Some(comp), node)])
                })?;
            }
            m.collect();
            Ok((m.last >= start).then(|| Position(start)..Position(m.last + 1)))
        })
    }

    fn get(&self, node: NodeId, entity: EntityId, component: &str) -> Result<Got> {
        self.need(Rights::READ)?;
        let m = self.m.borrow();
        self.at_node(&m, node)?;
        self.track(Range::Component {
            node,
            entity,
            component: component.into(),
        });
        m.scoped_read(&self.scope, node, entity, component, self.view(&m))
    }

    fn components(&self, node: NodeId, entity: EntityId) -> Result<Vec<(Name, Got)>> {
        self.need(Rights::READ)?;
        let m = self.m.borrow();
        self.at_node(&m, node)?;
        self.track(Range::Entity { node, entity });
        let v = self.view(&m);
        if !m.entity_in(&self.scope, node, entity, v)? {
            return Ok(vec![]);
        }
        m.components(node, entity, &self.scope, v)
    }

    fn history(
        &self,
        node: NodeId,
        entity: EntityId,
        component: &str,
        before: Option<Position>,
        limit: usize,
    ) -> Result<Vec<Entry>> {
        self.need(Rights::READ)?;
        let m = self.m.borrow();
        self.at_node(&m, node)?;
        self.track(Range::Component {
            node,
            entity,
            component: component.into(),
        });
        let v = self.view(&m);
        if !rules::covers(&self.scope.components, component) || !m.entity_in(&self.scope, node, entity, v)? {
            return Ok(vec![]);
        }
        let mut ps: Vec<u64> = Vec::new();
        let cell = m.cells.get(&(entity, component.into()));
        for map in [cell, m.dels.get(&entity)].into_iter().flatten() {
            for (x, l) in map {
                if m.graph.is_ancestor(*x, node) {
                    ps.extend(
                        l.iter()
                            .copied()
                            .filter(|p| before.is_none_or(|b| *p < b.0) && *p <= v.at),
                    );
                }
            }
        }
        ps.sort_by(|a, b| b.cmp(a));
        ps.truncate(limit);
        ps.into_iter()
            .map(|p| {
                let r = m.rec(p).unwrap();
                let result = match (&r.how, r.result_at(v.at)) {
                    (How::Delete, _) | (_, None) => None,
                    (_, Some((val, ver))) => Some(rules::field(&m.shape(component, val, ver, v.at)?, &r.path).clone())
                        .filter(|x| *x != Value::Nil),
                };
                Ok(Entry {
                    position: Position(p),
                    node: r.node,
                    made: match &r.how {
                        How::Func { field, func, arg } => Made::Write {
                            field: field.clone(),
                            func: func.clone(),
                            arg: arg.clone(),
                        },
                        How::Fixed => Made::Fixed { field: r.path.clone() },
                        How::Delete => Made::Delete,
                    },
                    result,
                    reverted: !r.toggles.iter().rev().find(|t| t.0 <= v.at).is_none_or(|t| t.1),
                })
            })
            .collect()
    }

    fn query(&self, node: NodeId, cond: &Cond, order: &[Sort], cursor: Option<&Cursor>, limit: usize) -> Result<Page> {
        self.need(Rights::READ)?;
        if limit == 0 {
            return Err(Error::invalid("a page holds at least one row"));
        }
        {
            let m = self.m.borrow();
            self.at_node(&m, node)?;
            self.cond_in(cond)?;
            order.iter().try_for_each(|s| self.comp_in(&s.field.component))?;
        }
        self.track(Range::Query {
            node,
            cond: cond.clone(),
        });
        if rules::query_names(cond, order).iter().any(|c| self.m.borrow().rebuilding(c)) {
            return Err(Error::NotCurrent);
        }
        if self.at.is_none() && !self.m.borrow_mut().prepare(cond, order) {
            return Err(Error::NotCurrent);
        }
        let m = self.m.borrow();
        let after = cursor.map(|c| rules::cursor_row(c, order)).transpose()?;
        let v = self.view(&m);
        let keys_of = |e: EntityId| -> Result<Vec<Value>> {
            let mut sides = |c: &str| Ok(m.scoped_read(&self.scope, node, e, c, v)?.sides());
            rules::sort_keys(order, &mut sides, &|f, a| m.call(f, a))
        };
        let past = |k: &[Value], e: EntityId| {
            after
                .as_ref()
                .is_none_or(|(ak, ae)| rules::row_cmp(order, (k, e), (ak, *ae)).is_gt())
        };
        let member = |e: EntityId| m.member(cond, node, e, &self.scope, v);
        let decls = Decls(&m);
        let page = |rows: Vec<(Vec<Value>, EntityId)>| {
            let next = (rows.len() > limit).then(|| rules::row_cursor(&rows[limit - 1].0, rows[limit - 1].1));
            Page {
                rows: rows.into_iter().take(limit).map(|r| r.1).collect(),
                next,
            }
        };
        let served = if self.at.is_none() {
            rules::served(order, cond, &decls)
        } else {
            None
        };
        if let Some(index) = served {
            return Ok(page(self.walk(
                &m,
                &index,
                order,
                node,
                after.as_ref(),
                limit + 1,
                &keys_of,
                &member,
            )?));
        }
        let cands = match self.at {
            None => self.candidates(&m, cond, node).unwrap_or_else(|| m.ents.clone()),
            Some(_) => m.ents.clone(),
        };
        let mut rows: Vec<(Vec<Value>, EntityId)> = Vec::new();
        for e in cands {
            if member(e)? {
                let k = keys_of(e)?;
                if past(&k, e) {
                    rows.push((k, e));
                }
            }
        }
        rows.sort_by(|a, b| rules::row_cmp(order, (&a.0, a.1), (&b.0, b.1)));
        Ok(page(rows))
    }

    fn build(&self, steps: usize) -> Result<bool> {
        self.transact(|m| m.build(steps))
    }

    fn built(&self) -> Vec<Built> {
        self.m.borrow().built_list()
    }

    fn list(&self, node: NodeId, component: &str, list: &Value, from: usize, limit: usize) -> Result<Vec<EntityId>> {
        self.need(Rights::READ)?;
        let m = self.m.borrow();
        self.at_node(&m, node)?;
        self.comp_in(component)?;
        self.track(Range::List {
            node,
            component: component.into(),
            list: list.clone(),
        });
        Ok(match list_read(&self.scope, &m, component, list, node, self.at)? {
            None => vec![],
            Some(ListRead::Rows(rows)) => rows.iter().skip(from).take(limit).map(|r| r.0).collect(),
            Some(ListRead::Skip { st, hidden, hidden_set }) => {
                let mut g = from;
                for r in &hidden {
                    if *r <= g {
                        g += 1;
                    } else {
                        break;
                    }
                }
                let mut out = Vec::new();
                let mut at = st.skip.select(g);
                while let Some(h) = at {
                    if out.len() == limit {
                        break;
                    }
                    if !hidden_set.contains(&h) {
                        out.push(st.skip.get(h).0);
                    }
                    at = st.skip.after(h);
                }
                out
            }
        })
    }

    fn rank(&self, node: NodeId, component: &str, list: &Value, entity: EntityId) -> Result<Option<usize>> {
        self.need(Rights::READ)?;
        let m = self.m.borrow();
        self.at_node(&m, node)?;
        self.comp_in(component)?;
        self.track(Range::List {
            node,
            component: component.into(),
            list: list.clone(),
        });
        Ok(match list_read(&self.scope, &m, component, list, node, self.at)? {
            None => None,
            Some(ListRead::Rows(rows)) => rows.iter().position(|r| r.0 == entity),
            Some(ListRead::Skip { st, hidden, hidden_set }) => st.by_ent.get(&entity).and_then(|rows| {
                rows.iter()
                    .map(|r| &r.1)
                    .filter(|h| !hidden_set.contains(h))
                    .map(|h| {
                        let r = st.skip.rank(*h);
                        r - hidden.partition_point(|x| *x < r)
                    })
                    .min()
            }),
        })
    }

    fn count(&self, node: NodeId, component: &str, list: &Value) -> Result<usize> {
        self.need(Rights::READ)?;
        let m = self.m.borrow();
        self.at_node(&m, node)?;
        self.comp_in(component)?;
        self.track(Range::List {
            node,
            component: component.into(),
            list: list.clone(),
        });
        Ok(match list_read(&self.scope, &m, component, list, node, self.at)? {
            None => 0,
            Some(ListRead::Rows(rows)) => rows.len(),
            Some(ListRead::Skip { st, hidden, .. }) => st.skip.len() - hidden.len(),
        })
    }

    fn tracking(&self) -> ModelStore {
        ModelStore {
            m: self.m.clone(),
            scope: self.scope.clone(),
            track: Some(Rc::new(RefCell::new(Vec::new()))),
            at: self.at,
        }
    }

    fn ranges(&self) -> Vec<Range> {
        self.track
            .as_ref()
            .map(|t| std::mem::take(&mut *t.borrow_mut()))
            .unwrap_or_default()
    }

    fn watch(&self, ranges: Vec<Range>, since: Position) -> Result<WatchId> {
        self.need(Rights::READ)?;
        let mut m = self.m.borrow_mut();
        if since.0 > m.last {
            return Err(Error::invalid("a watch can't start after the last position"));
        }
        for r in &ranges {
            match r {
                Range::Component { node, component, .. } | Range::List { node, component, .. } => {
                    self.at_node(&m, *node)?;
                    self.comp_in(component)?;
                }
                Range::Entity { node, .. } | Range::Children { node } => self.at_node(&m, *node)?,
                Range::Query { node, cond } => {
                    self.at_node(&m, *node)?;
                    self.cond_in(cond)?;
                }
            }
        }
        let id = WatchId(m.next_watch);
        m.next_watch += 1;
        let mut w = Watch {
            ranges,
            scope: self.scope.clone(),
            upto: since.0,
            pending: vec![],
        };
        w.pending = m.catch_up(&w)?;
        w.upto = m.last;
        m.watches.insert(id, w);
        Ok(id)
    }

    fn events(&self, watch: WatchId) -> Result<Vec<Event>> {
        let mut m = self.m.borrow_mut();
        let w = m
            .watches
            .get_mut(&watch)
            .filter(|w| w.scope == self.scope)
            .ok_or(Error::NotFound)?;
        Ok(std::mem::take(&mut w.pending))
    }

    fn unwatch(&self, watch: WatchId) -> Result<()> {
        let mut m = self.m.borrow_mut();
        if !m.watches.get(&watch).is_some_and(|w| w.scope == self.scope) {
            return Err(Error::NotFound);
        }
        m.watches.remove(&watch);
        Ok(())
    }

    fn put_blob(&self, bytes: &[u8], until: Time) -> Result<Hash> {
        self.need(Rights::WRITE)?;
        let h = rules::hash(bytes);
        let mut m = self.m.borrow_mut();
        match m.blobs.get_mut(&h) {
            Some(b) => b.until = b.until.max(until),
            None => {
                m.blobs.insert(
                    h,
                    Blob {
                        bytes: bytes.into(),
                        until,
                    },
                );
            }
        }
        m.collect();
        Ok(h)
    }

    fn blob(&self, node: NodeId, entity: EntityId, component: &str, hash: Hash) -> Result<Option<Arc<[u8]>>> {
        let named = self.get(node, entity, component)?.sides().iter().any(|v| {
            let mut found = false;
            rules::kept_in(v, &mut |k| found |= k == Kept::Blob(hash));
            found
        });
        Ok(if named {
            self.m.borrow().blobs.get(&hash).map(|b| b.bytes.clone())
        } else {
            None
        })
    }

    fn hold(&self, kind: &str, data: Value, until: Time) -> Result<HoldId> {
        self.need(Rights::WRITE)?;
        self.comp_in(kind)?;
        if rules::has_ref(&data) {
            return Err(Error::invalid("a stored value can't hold a reference"));
        }
        let mut m = self.m.borrow_mut();
        let id = HoldId(m.next_hold);
        m.next_hold += 1;
        m.holds.insert(
            id,
            Hold {
                kind: kind.into(),
                data,
                until,
                released: false,
            },
        );
        m.collect();
        Ok(id)
    }

    fn keep(&self, what: Kept, until: Time) -> Result<()> {
        self.need(Rights::WRITE)?;
        let mut m = self.m.borrow_mut();
        match what {
            Kept::Blob(h) => {
                if let Some(b) = m.blobs.get_mut(&h) {
                    b.until = b.until.max(until);
                }
            }
            Kept::Hold(h) => {
                if let Some(x) = m.holds.get_mut(&h)
                    && !x.released
                    && rules::covers(&self.scope.components, &x.kind)
                {
                    x.until = x.until.max(until);
                }
            }
        }
        Ok(())
    }

    fn releases(&self, kind: &str) -> Result<Vec<(HoldId, Value)>> {
        self.need(Rights::WRITE)?;
        self.comp_in(kind)?;
        let m = self.m.borrow();
        Ok(m.holds
            .iter()
            .filter(|(_, h)| h.released && &*h.kind == kind)
            .map(|(i, h)| (*i, h.data.clone()))
            .collect())
    }

    fn released(&self, kind: &str, hold: HoldId) -> Result<()> {
        self.need(Rights::WRITE)?;
        self.comp_in(kind)?;
        let mut m = self.m.borrow_mut();
        match m.holds.get(&hold) {
            Some(h) if h.released && &*h.kind == kind => {
                m.holds.remove(&hold);
                m.collect();
                Ok(())
            }
            _ => Err(Error::NotFound),
        }
    }
}
