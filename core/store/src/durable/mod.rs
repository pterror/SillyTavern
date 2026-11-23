//! The store on the engine: every rule of the interface, kept in a log of records and the keyspace derived from
//! them ([`Log`]). The log is the history: each position is a record, and what a position did is read back from
//! it. Content nodes' encodings and graph nodes are kept in the engine's cache, bounded in bytes with everything else
//! it caches; what the store holds in memory besides is the registry of indexes and declarations, and what the
//! operation running holds (its own entries until they are committed, the ids of what it read back).
//!
//! A write runs in a [`Tx`] on a stage: what it reads is what it wrote over the snapshot the stage was made on, and
//! the entries it derives (values with their history, index rows with the positions they hold between, list
//! placements, counts) go to the stage, which spills what memory can't hold, and to the log with its records as one
//! commit only when every part of it succeeded. A read runs on a snapshot.

mod built;
mod cells;
mod codec;
mod content;
mod disk;
mod graph;
mod kept;
mod keys;
mod lists;
mod ops;
mod query;
mod rows;
mod state;
mod tx;
mod watch;

use std::cell::{Cell, RefCell};
use std::collections::{BTreeMap, BTreeSet};
use std::ops::Range as Span;
use std::rc::Rc;
use std::sync::Arc;

pub use disk::{Cacheable, Fault, Keys, Log, RecordAt, Records, Staging};
pub use keys::prefix;
pub use ops::Replay;

/// The length of a value in the encoding whose byte order is key order.
pub(crate) fn value_len(v: &Value) -> u64 {
    codec::value_bytes(v).len() as u64
}

use self::built::Need;
use self::cells::{How, View};
use self::codec::u64_of;
use self::ops::{Answer, Op};
use self::query::Q;
use self::state::{Ix, Meta, Registry};
use self::tx::{Decoded, Tx, storage};
use self::watch::Watch;
use crate::interface::*;
use crate::rules;

struct St {
    meta: Meta,
    reg: Arc<Registry>,
    /// Registry entries changed by reads (a query's use of a built index), written with the next commit.
    dirty: BTreeSet<u64>,
    wanted: Vec<Need>,
    /// The next entity and hold ids to hand out; ids up to `meta.ents` and `meta.holds` are reserved.
    next_ent: u64,
    next_hold: u64,
    /// How many entity ids the next reservation takes. An id is reserved durably before it is handed out, so no id
    /// is handed out twice; reservations double, so handing out n ids writes O(log n) of them, and a restart skips at
    /// most as many ids as were handed out since the store opened.
    reserve: u64,
}

struct Shared<L: Log> {
    log: L,
    run: Rc<dyn Run>,
    config: Config,
    st: RefCell<St>,
    /// The namespace of this store's own entries in the cache.
    ns: u64,
    watches: RefCell<BTreeMap<WatchId, Watch>>,
    next_watch: Cell<u64>,
}

pub struct DurableStore<L: Log> {
    s: Rc<Shared<L>>,
    scope: Scope,
    track: Option<Rc<RefCell<Vec<Range>>>>,
    /// The position a handle from [`Store::at`] reads as of.
    at: Option<u64>,
}

impl<L: Log> Clone for DurableStore<L> {
    fn clone(&self) -> Self {
        DurableStore {
            s: self.s.clone(),
            scope: self.scope.clone(),
            track: self.track.clone(),
            at: self.at,
        }
    }
}

/// What one write leaves besides its entries.
struct Done {
    meta: Meta,
    reg: Arc<Registry>,
    gone_nodes: Vec<NodeId>,
}

impl<L: Log> Shared<L> {
    fn decoded<'a>(&self, ids: &'a tx::Ids) -> Decoded<'a> {
        Decoded { ids, ns: Some(self.ns) }
    }

    fn read<T>(&self, f: impl FnOnce(&Tx<'_, L::View<'_>>) -> Result<T>) -> Result<T> {
        let st = self.st.borrow();
        let last = self.log.last();
        let ids = tx::Ids::default();
        self.log.read(|keys| {
            let tx = Tx::new(keys, last, st.meta.clone(), st.reg.clone(), &*self.run, self.config, self.decoded(&ids));
            f(&tx)
        })
    }

    /// Runs a write on a stage, writing its records there as it goes, and commits them with what it derived there,
    /// all or none. A write that wrote no entry and says it needn't be written now (a query's use of a built index)
    /// keeps its counters and registry in memory, for the next commit.
    fn op(&self, op: Op) -> Result<Answer> {
        let soft = matches!(op, Op::Prepare { .. });
        let mut stage = self.log.stage();
        let first = L::next(&stage);
        let ids = tx::Ids::default();
        let decoded = self.decoded(&ids);
        let (answer, out) = {
            let mut st = self.st.borrow_mut();
            let st = &mut *st;
            let rec = ops::Recording {
                inner: &*self.run,
                decoded,
                facts: RefCell::new(BTreeMap::new()),
            };
            let start = ops::Start {
                meta: st.meta.clone(),
                reg: st.reg.clone(),
                dirty: st.dirty.clone(),
                config: self.config,
            };
            let live = self.watches.borrow().iter().map(|(id, w)| (*id, w.clone())).collect();
            let dirty: Vec<(u64, Option<Ix>)> = start
                .dirty
                .iter()
                .map(|id| (*id, start.reg.ix.get(id).cloned()))
                .collect();
            ops::header(&mut stage, &start.meta, &dirty, self.config.index_space);
            let (node, changes): (NodeId, &[Change]) = match &op {
                Op::Apply { node, changes, .. } => (*node, changes),
                _ => (NodeId(0), &[]),
            };
            let mut listed = ops::stepped(&op).then_some(ops::Listed {
                node,
                changes,
                at: 0,
                rec: &rec,
            });
            if listed.is_some() {
                ops::stepped_frame(&mut stage, &op)?;
            }
            let mut none = ops::NoSteps;
            let steps: &mut dyn ops::Steps<L::Stage> = match &mut listed {
                Some(l) => l,
                None => &mut none,
            };
            let (answer, mut tx) = ops::run_op(&mut stage, &start, &rec, decoded, live, &op, first - 1, steps, None)?;
            let now = !soft || matches!(answer, Answer::Prepared(_, true, _));
            if !tx.wrote() && (!now || (tx.reg_dirty.is_empty() && tx.meta == start.meta)) {
                let ran = ops::Ran::of(answer, &mut tx);
                st.dirty.extend(ran.reg_dirty.iter().copied());
                st.meta = ran.meta;
                st.reg = ran.reg;
                (ran.answer, None)
            } else {
                if listed.is_none() {
                    ops::op_frame(&mut tx, &rec.facts.borrow(), &op)?;
                }
                let ran = ops::Ran::of(answer, &mut tx);
                tx.finish(&start.dirty);
                tx.settle(None)?;
                let done = Done {
                    meta: ran.meta,
                    reg: ran.reg,
                    gone_nodes: ran.gone_nodes,
                };
                (ran.answer, Some((done, ran.emitted)))
            }
        };
        let Some((done, emitted)) = out else {
            return Ok(answer);
        };
        let old_last = self.log.last();
        self.log.commit(stage).map_err(storage)?;
        {
            let mut st = self.st.borrow_mut();
            st.meta = done.meta;
            st.reg = done.reg;
            st.dirty.clear();
        }
        let d = self.decoded(&ids);
        for n in done.gone_nodes {
            if let Some(k) = d.own(tx::entry::GRAPH, &n.0.to_be_bytes()) {
                self.log.uncache(&k);
            }
        }
        let last = self.log.last();
        if last > old_last {
            let mut ws = self.watches.borrow_mut();
            for (id, ev) in emitted {
                if let Some(w) = ws.get_mut(&id) {
                    w.pending.push(ev);
                }
            }
            for w in ws.values_mut() {
                w.upto = last;
            }
        }
        Ok(answer)
    }
}

impl<L: Log> Drop for Shared<L> {
    fn drop(&mut self) {
        if !self.st.borrow().dirty.is_empty() {
            let _ = self.op(Op::Flush);
        }
    }
}

impl<L: Log> DurableStore<L> {
    /// A handle reaching everything on the store `log` holds, empty or as it was left.
    pub fn open(log: L, run: Rc<dyn Run>, config: Config) -> Result<DurableStore<L>> {
        let (meta, reg) = log.read(|keys| -> Result<_> {
            let meta = keys
                .get(&keys::meta("meta"), |b| b.map_or(Ok(Meta::new()), Meta::decode))
                .map_err(storage)??;
            Ok((meta, Registry::read(keys)?))
        })?;
        let st = St {
            next_ent: meta.ents,
            next_hold: meta.holds,
            meta,
            reg: Arc::new(reg),
            dirty: BTreeSet::new(),
            wanted: Vec::new(),
            reserve: 1,
        };
        Ok(DurableStore {
            s: Rc::new(Shared {
                log,
                run,
                config,
                st: RefCell::new(st),
                ns: tx::namespace(),
                watches: RefCell::new(BTreeMap::new()),
                next_watch: Cell::new(1),
            }),
            scope: Scope::all(),
            track: None,
            at: None,
        })
    }

    /// Whether every value node is stored with the count of what names it, and only while something does.
    #[doc(hidden)]
    pub fn content_counts_hold(&self) -> Result<bool> {
        self.s.read(|tx| tx.content_counts_hold())
    }

    /// The log the store is kept in.
    pub fn log(&self) -> &L {
        &self.s.log
    }

    fn need(&self, r: Rights) -> Result<()> {
        if self.scope.rights.has(r) && (self.at.is_none() || r == Rights::READ) {
            Ok(())
        } else {
            Err(Error::Denied)
        }
    }

    fn node_in<K: Keys>(&self, tx: &Tx<'_, K>, n: NodeId) -> Result<bool> {
        let Some(g) = tx.gnode(n)? else { return Ok(false) };
        if self.at.is_some_and(|p| g.made > p) {
            return Ok(false);
        }
        match &self.scope.nodes {
            None => Ok(true),
            Some(roots) => {
                for r in roots {
                    if tx.is_ancestor(*r, n)? {
                        return Ok(true);
                    }
                }
                Ok(false)
            }
        }
    }

    fn at_node<K: Keys>(&self, tx: &Tx<'_, K>, n: NodeId) -> Result<()> {
        if self.node_in(tx, n)? {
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
    fn writable<K: Keys>(&self, tx: &Tx<'_, K>, n: NodeId, e: EntityId) -> Result<()> {
        if e.0 == 0 || e.0 >= self.s.st.borrow().next_ent {
            return Err(Error::NotFound);
        }
        if tx.fresh(e)? || tx.entity_in(&self.scope, n, e, tx.now_view())? {
            Ok(())
        } else {
            Err(Error::NotFound)
        }
    }

    fn view<K: Keys>(&self, tx: &Tx<'_, K>) -> View {
        View::asof(self.at.unwrap_or(tx.last))
    }

    fn track(&self, r: Range) {
        if let Some(t) = &self.track {
            let mut t = t.borrow_mut();
            if !t.contains(&r) {
                t.push(r);
            }
        }
    }

    fn whole(&self) -> bool {
        self.scope.nodes.is_none() && self.scope.components.is_none() && self.scope.entities.is_none()
    }

    fn comp_ok(&self, c: &Option<Name>) -> Result<bool> {
        Ok(match c {
            Some(c) => rules::covers(&self.scope.components, c),
            None => self.scope.components.is_none(),
        })
    }
}

impl<L: Log> Store for DurableStore<L> {
    fn scope(&self) -> &Scope {
        &self.scope
    }

    fn narrow(&self, n: Narrow) -> Result<Self> {
        let mut s = self.scope.clone();
        if let Some(nodes) = n.nodes {
            self.s.read(|tx| nodes.iter().try_for_each(|x| self.at_node(tx, *x)))?;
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
        Ok(DurableStore {
            s: self.s.clone(),
            scope: s,
            track: None,
            at: self.at,
        })
    }

    fn position(&self) -> Position {
        Position(self.at.unwrap_or(self.s.log.last()))
    }

    fn at(&self, position: Position) -> Result<Self> {
        if position.0 > self.position().0 {
            return Err(Error::invalid(
                "a store can't be read as of a position it hasn't reached",
            ));
        }
        Ok(DurableStore {
            s: self.s.clone(),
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
        self.s.read(|tx| {
            for (i, p) in parents.iter().enumerate() {
                self.at_node(tx, *p)?;
                if parents[..i].contains(p) {
                    return Err(Error::invalid("a parent is named twice"));
                }
            }
            Ok(())
        })?;
        self.s
            .op(Op::Node {
                parents: parents.to_vec(),
            })
            .map(|a| a.node())
    }

    fn parents(&self, node: NodeId) -> Result<Vec<NodeId>> {
        self.need(Rights::READ)?;
        self.s.read(|tx| {
            self.at_node(tx, node)?;
            let mut out = Vec::new();
            for p in tx.parents_of(node)? {
                if self.node_in(tx, p)? {
                    out.push(p);
                }
            }
            Ok(out)
        })
    }

    fn children(&self, node: NodeId, after: Option<NodeId>, limit: usize) -> Result<Vec<NodeId>> {
        self.need(Rights::READ)?;
        self.track(Range::Children { node });
        self.s.read(|tx| {
            self.at_node(tx, node)?;
            if let Some(a) = after
                && (!tx.has(&keys::kid(node, a))? || !self.node_in(tx, a)?)
            {
                return Err(Error::NotFound);
            }
            let mut out = Vec::new();
            let mut from = after;
            while out.len() < limit {
                let page = tx.children_of(node, from, limit - out.len())?;
                let Some(&last) = page.last() else { break };
                for c in page {
                    if self.node_in(tx, c)? {
                        out.push(c);
                    }
                }
                from = Some(last);
            }
            Ok(out)
        })
    }

    fn entity(&self) -> Result<EntityId> {
        self.need(Rights::WRITE)?;
        let (e, reserve) = {
            let mut st = self.s.st.borrow_mut();
            let e = st.next_ent;
            st.next_ent += 1;
            (e, (st.next_ent > st.meta.ents).then_some(st.reserve))
        };
        if let Some(n) = reserve {
            let r = self.s.op(Op::Reserve { ents: e + n }).map(|_| ());
            if let Err(err) = r {
                self.s.st.borrow_mut().next_ent = e;
                return Err(err);
            }
            self.s.st.borrow_mut().reserve = n.saturating_mul(2);
        }
        Ok(EntityId(e))
    }

    fn declare(&self, component: &str, decl: Decl) -> Result<Position> {
        self.need(Rights::DECLARE)?;
        self.comp_in(component)?;
        let c: Name = component.into();
        self.s.read(|tx| {
            let old = tx.decl(component)?.and_then(|d| d.schema).map_or(0, |s| s.version);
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
            Ok(())
        })?;
        self.s
            .op(Op::Declare {
                c: c.clone(),
                decl: decl.clone(),
            })
            .map(|a| a.pos())
    }

    fn apply(&self, node: NodeId, changes: Vec<Change>) -> Result<Span<Position>> {
        self.need(Rights::WRITE)?;
        self.s.read(|tx| {
            self.at_node(tx, node)?;
            for ch in &changes {
                match ch {
                    Change::Write { entity, component, .. } => {
                        self.comp_in(component)?;
                        self.writable(tx, node, *entity)?;
                    }
                    Change::Delete { entity } => {
                        if self.scope.components.is_some() {
                            return Err(Error::Denied);
                        }
                        self.writable(tx, node, *entity)?;
                    }
                    Change::Revert { position } => {
                        let b = tx.bottom(position.0)?.ok_or(Error::NotFound)?;
                        let r = tx.rec(b)?.ok_or(Error::NotFound)?;
                        self.at_node(tx, r.node)?;
                        match &r.comp {
                            Some(c) => self.comp_in(c)?,
                            None if self.scope.components.is_some() => return Err(Error::Denied),
                            None => {}
                        }
                        self.writable(tx, r.node, r.entity)?;
                    }
                }
            }
            Ok(())
        })?;
        let wanted = self.s.st.borrow().wanted.clone();
        self.s.op(Op::Apply { node, changes, wanted }).map(|a| a.span())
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
        self.s.read(|tx| {
            self.at_node(tx, node)?;
            self.writable(tx, node, entity)
        })?;
        let c: Name = component.into();
        self.s
            .op(Op::Squash {
                node,
                entity,
                c: c.clone(),
                from,
                to,
            })
            .map(|a| a.opt_pos())
    }

    fn purge(&self, what: Purge) -> Result<Position> {
        self.need(Rights::REWRITE)?;
        let (gone_recs, gone_node) = self.s.read(|tx| {
            let mut gone = BTreeSet::new();
            let mut node = None;
            match &what {
                Purge::Change(p) => {
                    let r = tx.rec(p.0)?.ok_or(Error::NotFound)?;
                    self.at_node(tx, r.node)?;
                    match &r.comp {
                        Some(c) => self.comp_in(c)?,
                        None if self.scope.components.is_some() => return Err(Error::Denied),
                        None => {}
                    }
                    self.writable(tx, r.node, r.entity)?;
                    gone.insert(p.0);
                }
                Purge::Entity(e) => {
                    for (k, _) in tx.all(&keys::eposes(*e))? {
                        let p = u64_of(&k[k.len() - 8..])?;
                        if let Some(r) = tx.rec(p)?
                            && self.comp_ok(&r.comp)?
                            && self.node_in(tx, r.node)?
                        {
                            gone.insert(p);
                        }
                    }
                }
                Purge::Node(n) => {
                    self.at_node(tx, *n)?;
                    node = Some(*n);
                }
            }
            Ok((gone, node))
        })?;
        self.s
            .op(Op::Purge {
                what: what.clone(),
                gone: gone_recs.clone(),
                node: gone_node,
                scope: self.scope.nodes.clone(),
            })
            .map(|a| a.pos())
    }

    fn expire(&self, now: Time) -> Result<Option<Span<Position>>> {
        if !self.whole() || self.scope.rights != Rights::ALL {
            return Err(Error::Denied);
        }
        self.s.op(Op::Expire { now }).map(|a| a.opt_span())
    }

    fn get(&self, node: NodeId, entity: EntityId, component: &str) -> Result<Got> {
        self.need(Rights::READ)?;
        self.track(Range::Component {
            node,
            entity,
            component: component.into(),
        });
        self.s.read(|tx| {
            self.at_node(tx, node)?;
            tx.scoped_read(&self.scope, node, entity, component, self.view(tx))
        })
    }

    fn components(&self, node: NodeId, entity: EntityId) -> Result<Vec<(Name, Got)>> {
        self.need(Rights::READ)?;
        self.track(Range::Entity { node, entity });
        self.s.read(|tx| {
            self.at_node(tx, node)?;
            tx.scoped_components(&self.scope, node, entity, self.view(tx))
        })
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
        self.track(Range::Component {
            node,
            entity,
            component: component.into(),
        });
        self.s.read(|tx| {
            self.at_node(tx, node)?;
            let v = self.view(tx);
            if !rules::covers(&self.scope.components, component) || !tx.entity_in(&self.scope, node, entity, v)? {
                return Ok(vec![]);
            }
            tx.history(node, entity, component, before.map(|b| b.0), limit, v)
        })
    }

    fn query(&self, node: NodeId, cond: &Cond, order: &[Sort], cursor: Option<&Cursor>, limit: usize) -> Result<Page> {
        self.need(Rights::READ)?;
        if limit == 0 {
            return Err(Error::invalid("a page holds at least one row"));
        }
        self.s.read(|tx| self.at_node(tx, node))?;
        self.cond_in(cond)?;
        order.iter().try_for_each(|s| self.comp_in(&s.field.component))?;
        self.track(Range::Query {
            node,
            cond: cond.clone(),
        });
        if rules::query_names(cond, order).iter().any(|c| self.s.st.borrow().reg.rebuilding(c)) {
            return Err(Error::NotCurrent);
        }
        if self.at.is_none() && !self.prepare(cond, order)? {
            return Err(Error::NotCurrent);
        }
        let after = cursor.map(|c| rules::cursor_row(c, order)).transpose()?;
        self.s.read(|tx| {
            let q = Q {
                n: node,
                past: self.at,
                scope: &self.scope,
            };
            tx.query_page(&q, cond, order, after.as_ref(), limit)
        })
    }

    fn build(&self, steps: usize) -> Result<bool> {
        let wanted = self.s.st.borrow().wanted.clone();
        self.s
            .op(Op::Build {
                steps,
                wanted: wanted.clone(),
            })
            .map(|a| a.flag())
    }

    fn built(&self) -> Vec<Built> {
        self.s.read(|tx| Ok(tx.built_list())).unwrap_or_default()
    }

    fn list(&self, node: NodeId, component: &str, list: &Value, from: usize, limit: usize) -> Result<Vec<EntityId>> {
        self.need(Rights::READ)?;
        self.comp_in(component)?;
        self.track(Range::List {
            node,
            component: component.into(),
            list: list.clone(),
        });
        self.s.read(|tx| {
            self.at_node(tx, node)?;
            match tx.list_read(&self.scope, component, list, node, self.view(tx).at)? {
                None => Ok(vec![]),
                Some(r) => tx.list_page(&r, from, limit),
            }
        })
    }

    fn rank(&self, node: NodeId, component: &str, list: &Value, entity: EntityId) -> Result<Option<usize>> {
        self.need(Rights::READ)?;
        self.comp_in(component)?;
        self.track(Range::List {
            node,
            component: component.into(),
            list: list.clone(),
        });
        self.s.read(|tx| {
            self.at_node(tx, node)?;
            match tx.list_read(&self.scope, component, list, node, self.view(tx).at)? {
                None => Ok(None),
                Some(r) => tx.list_rank(&r, entity),
            }
        })
    }

    fn count(&self, node: NodeId, component: &str, list: &Value) -> Result<usize> {
        self.need(Rights::READ)?;
        self.comp_in(component)?;
        self.track(Range::List {
            node,
            component: component.into(),
            list: list.clone(),
        });
        self.s.read(|tx| {
            self.at_node(tx, node)?;
            match tx.list_read(&self.scope, component, list, node, self.view(tx).at)? {
                None => Ok(0),
                Some(r) => tx.list_count(&r),
            }
        })
    }

    fn tracking(&self) -> Self {
        DurableStore {
            s: self.s.clone(),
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
        if since.0 > self.s.log.last() {
            return Err(Error::invalid("a watch can't start after the last position"));
        }
        let w = self.s.read(|tx| {
            for r in &ranges {
                match r {
                    Range::Component { node, component, .. } | Range::List { node, component, .. } => {
                        self.at_node(tx, *node)?;
                        self.comp_in(component)?;
                    }
                    Range::Entity { node, .. } | Range::Children { node } => self.at_node(tx, *node)?,
                    Range::Query { node, cond } => {
                        self.at_node(tx, *node)?;
                        self.cond_in(cond)?;
                    }
                }
            }
            let mut w = Watch {
                ranges: ranges.clone(),
                scope: self.scope.clone(),
                upto: since.0,
                pending: vec![],
            };
            w.pending = tx.catch_up(&w)?;
            w.upto = tx.last;
            Ok(w)
        })?;
        let id = WatchId(self.s.next_watch.get());
        self.s.next_watch.set(id.0 + 1);
        self.s.watches.borrow_mut().insert(id, w);
        Ok(id)
    }

    fn events(&self, watch: WatchId) -> Result<Vec<Event>> {
        let mut ws = self.s.watches.borrow_mut();
        let w = ws
            .get_mut(&watch)
            .filter(|w| w.scope == self.scope)
            .ok_or(Error::NotFound)?;
        Ok(std::mem::take(&mut w.pending))
    }

    fn unwatch(&self, watch: WatchId) -> Result<()> {
        let mut ws = self.s.watches.borrow_mut();
        if !ws.get(&watch).is_some_and(|w| w.scope == self.scope) {
            return Err(Error::NotFound);
        }
        ws.remove(&watch);
        Ok(())
    }

    fn put_blob(&self, bytes: &[u8], until: Time) -> Result<Hash> {
        self.need(Rights::WRITE)?;
        self.s
            .op(Op::Blob {
                bytes: bytes.to_vec(),
                until,
            })
            .map(|a| a.hash())
    }

    fn blob(&self, node: NodeId, entity: EntityId, component: &str, hash: Hash) -> Result<Option<Arc<[u8]>>> {
        let named = self.get(node, entity, component)?.sides().iter().any(|v| {
            let mut found = false;
            rules::kept_in(v, &mut |k| found |= k == Kept::Blob(hash));
            found
        });
        if !named {
            return Ok(None);
        }
        self.s.read(|tx| Ok(tx.blob_bytes(&hash)?.map(Arc::from)))
    }

    fn hold(&self, kind: &str, data: Value, until: Time) -> Result<HoldId> {
        self.need(Rights::WRITE)?;
        self.comp_in(kind)?;
        if rules::has_ref(&data) {
            return Err(Error::invalid("a stored value can't hold a reference"));
        }
        let id = {
            let mut st = self.s.st.borrow_mut();
            let id = st.next_hold;
            st.next_hold += 1;
            id
        };
        let r = self
            .s
            .op(Op::Hold {
                id,
                kind: kind.into(),
                data: data.clone(),
                until,
            })
            .map(|_| ());
        if let Err(e) = r {
            self.s.st.borrow_mut().next_hold = id;
            return Err(e);
        }
        Ok(HoldId(id))
    }

    fn keep(&self, what: Kept, until: Time) -> Result<()> {
        self.need(Rights::WRITE)?;
        self.s
            .op(Op::Keep {
                what,
                until,
                comps: self.scope.components.clone(),
            })
            .map(|_| ())
    }

    fn releases(&self, kind: &str) -> Result<Vec<(HoldId, Value)>> {
        self.need(Rights::WRITE)?;
        self.comp_in(kind)?;
        self.s.read(|tx| tx.releases(kind))
    }

    fn released(&self, kind: &str, hold: HoldId) -> Result<()> {
        self.need(Rights::WRITE)?;
        self.comp_in(kind)?;
        self.s
            .op(Op::Released {
                kind: kind.into(),
                hold,
            })
            .map(|_| ())
    }
}

impl<L: Log> DurableStore<L> {
    /// Readies a query's indexes: marks those it reads used and starts building those it lacks. A start or a drop
    /// is written at once, a use with the next write.
    fn prepare(&self, cond: &Cond, order: &[Sort]) -> Result<bool> {
        let Answer::Prepared(ready, _, wanted) = self.s.op(Op::Prepare {
            cond: cond.clone(),
            order: order.to_vec(),
        })?
        else {
            unreachable!("a query's preparing answers what it prepared")
        };
        self.s.st.borrow_mut().wanted = wanted;
        Ok(ready)
    }
}

impl<K: Keys> Tx<'_, K> {
    /// The changes that made the component's value at the node, along its ancestry, newest first, before `before`:
    /// the history entries of each path its first-parent ancestry crosses up to the depth it crosses at, and of each
    /// side of the merges on it.
    fn history(
        &self,
        node: NodeId,
        e: EntityId,
        c: &str,
        before: Option<u64>,
        limit: usize,
        v: View,
    ) -> Result<Vec<Entry>> {
        let hi = before.unwrap_or(u64::MAX).min(v.at.saturating_add(1));
        let mut spans: Vec<(u64, u32, u32)> = Vec::new();
        for s in self.segments(node)? {
            let s = s?;
            spans.push((s.path, 0, s.cut));
        }
        let mut m = self.gn(node)?.merge;
        while let Some(x) = m {
            for s in self.sides(x)? {
                spans.push((s.path, s.from, s.to));
            }
            let first = self.gn(x)?.first().ok_or_else(|| codec::corrupt("a merge without parents"))?;
            m = self.gn(first)?.merge;
        }
        let mut ps: Vec<u64> = Vec::new();
        for (p, lo, top) in spans {
            for comp in [Some(c), None] {
                let prefix = keys::ehists(e, comp, p);
                let end = keys::ehist(e, comp, p, hi);
                let mut got = 0;
                let mut bad = None;
                self.visit(&prefix, &end, true, |k, b| {
                    match (u64_of(&k[k.len() - 8..]), codec::var_of(b)) {
                        (Ok(pos), Ok(d)) => {
                            let d = d as u32;
                            if lo <= d && d <= top {
                                ps.push(pos);
                                got += 1;
                            }
                        }
                        (Err(err), _) | (_, Err(err)) => bad = Some(err),
                    }
                    bad.is_none() && got < limit
                })?;
                if let Some(err) = bad {
                    return Err(err);
                }
            }
        }
        ps.sort_by(|a, b| b.cmp(a));
        ps.dedup();
        ps.truncate(limit);
        ps.into_iter()
            .map(|p| {
                let r = self.must_rec(p)?;
                let result = match (&r.how, r.result_at(v.at)) {
                    (How::Delete, _) | (_, None) => None,
                    (_, Some((val, ver))) => {
                        Some(rules::field(&self.shape(c, &self.load(val)?, ver, v.at)?, &r.path).clone())
                            .filter(|x| *x != Value::Nil)
                    }
                };
                Ok(Entry {
                    position: Position(p),
                    node: r.node,
                    made: match &r.how {
                        How::Func { .. } => {
                            let (func, field, arg) = self.write_at(p)?;
                            Made::Write { field, func, arg }
                        }
                        How::Fixed => Made::Fixed { field: r.path.clone() },
                        How::Delete => Made::Delete,
                    },
                    result,
                    reverted: !r.toggles.iter().rev().find(|t| t.0 <= v.at).is_none_or(|t| t.1),
                })
            })
            .collect()
    }

    /// Takes the components the entity no longer has a change to off its lists, and the entity once it has none.
    fn drop_comps(&mut self, e: EntityId) -> Result<()>
    where
        K: Staging,
    {
        for c in self.comps_of(e)? {
            let p = keys::owns(e, Some(&c));
            if self.first_in(&p, &codec::prefix_end(&p))?.is_none() {
                self.del(keys::ecomp(e, &c));
                self.del(keys::compe(&c, e));
            }
        }
        let p = keys::owns_all(e);
        if self.first_in(&p, &codec::prefix_end(&p))?.is_none() {
            self.del(keys::ent(e));
        }
        Ok(())
    }

}
