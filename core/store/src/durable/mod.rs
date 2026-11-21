//! The store on the engine: every rule of the interface, kept in a log of records and the keyspace derived from
//! them ([`Log`]). What it holds in memory is bounded by constants (caches, the registry of indexes) and by the
//! operation running (its own entries until they are committed).
//!
//! A write runs in a [`Tx`]: what it reads is what it wrote over the snapshot it started from, and the entries it
//! derives (values with their history, index rows with the positions they hold between, list placements, counts)
//! go to the log as one commit only when every part of it succeeded. A read runs on a snapshot.

mod built;
mod cells;
mod codec;
mod disk;
mod graph;
mod keys;
mod kept;
mod lists;
mod query;
mod rows;
mod state;
mod tx;
mod watch;

use std::cell::{Cell, RefCell};
use std::collections::{BTreeMap, BTreeSet, HashSet};
use std::ops::Range as Span;
use std::rc::Rc;
use std::sync::Arc;

pub use disk::{Derived, Keys, Log, derive};

/// The length of a value in the encoding whose byte order is key order.
pub(crate) fn value_len(v: &Value) -> u64 {
    codec::value_bytes(v).len() as u64
}

use self::built::Need;
use self::cells::{Ent, How, View};
use self::codec::u64_of;
use self::query::Q;
use self::state::{Ix, Meta, Registry};
use self::tx::{Caches, Tx, storage};
use self::watch::{Step, Watch};
use crate::interface::*;
use crate::rules;

/// Entity and hold ids are reserved this many at a time, so handing one out rarely writes.
const RESERVE: u64 = 1024;
/// The size a commit's records are cut at.
const RECORD: usize = 256 << 10;

struct St {
    meta: Meta,
    reg: Rc<Registry>,
    /// Registry entries changed by reads (a query's use of a built index), written with the next commit.
    dirty: BTreeSet<u64>,
    wanted: Vec<Need>,
    /// The next entity and hold ids to hand out; ids up to `meta.ents` and `meta.holds` are reserved.
    next_ent: u64,
    next_hold: u64,
}

struct Shared<L: Log> {
    log: L,
    run: Rc<dyn Run>,
    config: Config,
    st: RefCell<St>,
    cache: RefCell<Caches>,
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
    reg: Rc<Registry>,
    clear_graph: bool,
    clear_decls: bool,
}

impl<L: Log> Shared<L> {
    fn read<T>(&self, f: impl FnOnce(&Tx) -> Result<T>) -> Result<T> {
        let st = self.st.borrow();
        self.log.read(|keys| {
            let tx = Tx::new(keys, st.meta.clone(), st.reg.clone(), &*self.run, self.config, &self.cache);
            f(&tx)
        })
    }

    /// Runs `f` on a transaction and commits what it wrote, all or none.
    fn write<T>(&self, f: impl FnOnce(&mut Tx) -> Result<T>) -> Result<T> {
        self.exec(|tx| f(tx).map(|t| (t, true)))
    }

    /// Runs `f` on a transaction. What it wrote is committed, all or none; when it wrote no entry and says it
    /// needn't be written now, its counters and registry are kept in memory and written with the next commit.
    fn exec<T>(&self, f: impl FnOnce(&mut Tx) -> Result<(T, bool)>) -> Result<T> {
        let (t, out) = {
            let mut st = self.st.borrow_mut();
            let st = &mut *st;
            self.log.read(|keys| -> Result<_> {
                let mut tx = Tx::new(keys, st.meta.clone(), st.reg.clone(), &*self.run, self.config, &self.cache);
                tx.live = self.watches.borrow().iter().map(|(id, w)| (*id, w.clone())).collect();
                let (t, now) = f(&mut tx)?;
                if !tx.wrote() && (!now || (tx.reg_dirty.is_empty() && tx.meta == st.meta)) {
                    st.dirty.extend(tx.reg_dirty.iter().copied());
                    st.meta = tx.meta;
                    st.reg = tx.reg;
                    return Ok((t, None));
                }
                for id in tx.reg_dirty.clone().iter().chain(&st.dirty) {
                    match tx.reg.ix.get(id) {
                        Some(x) => {
                            let b = x.encode();
                            tx.put(keys::ixmeta(*id), b);
                        }
                        None => tx.del(keys::ixmeta(*id)),
                    }
                }
                tx.put(keys::meta("meta"), tx.meta.encode());
                let done = Done {
                    meta: tx.meta.clone(),
                    reg: tx.reg.clone(),
                    clear_graph: tx.cleared_graph,
                    clear_decls: tx.declared,
                };
                let tags: Vec<Vec<u8>> = std::mem::take(&mut tx.tags).into_iter().collect();
                let releases: Vec<(u64, u64)> = std::mem::take(&mut tx.releases).into_iter().collect();
                let emitted = std::mem::take(&mut tx.emitted);
                Ok((t, Some((tx.into_entries(), tags, releases, done, emitted))))
            })?
        };
        let Some((entries, tags, releases, done, emitted)) = out else {
            return Ok(t);
        };
        let records = disk::records(entries, &tags, &releases, RECORD);
        self.log.commit(records).map_err(storage)?;
        let old_last = {
            let mut st = self.st.borrow_mut();
            let old = st.meta.last;
            st.meta = done.meta;
            st.reg = done.reg;
            st.dirty.clear();
            old
        };
        {
            let mut c = self.cache.borrow_mut();
            if done.clear_graph {
                c.graph.clear();
            }
            if done.clear_decls {
                c.decls.clear();
            }
        }
        let last = self.st.borrow().meta.last;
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
        Ok(t)
    }
}

impl<L: Log> Drop for Shared<L> {
    fn drop(&mut self) {
        if !self.st.borrow().dirty.is_empty() {
            let _ = self.write(|_| Ok(()));
        }
    }
}

fn opened(meta: Option<Vec<u8>>) -> Result<Meta> {
    match meta {
        Some(b) => Meta::decode(&b),
        None => Ok(Meta::new()),
    }
}

impl<L: Log> DurableStore<L> {
    /// A handle reaching everything on the store `log` holds, empty or as it was left.
    pub fn open(log: L, run: Rc<dyn Run>, config: Config) -> Result<DurableStore<L>> {
        let (meta, reg) = log.read(|keys| -> Result<_> {
            let meta = opened(keys.get(&keys::meta("meta")).map_err(storage)?)?;
            let mut reg = Registry::default();
            let (s, e) = keys::table(keys::IXMETA);
            for (k, v) in keys.scan(&s, &e, usize::MAX, false).map_err(storage)? {
                reg.ix.insert(u64_of(&k[1..9])?, Ix::decode(&v)?);
            }
            Ok((meta, reg))
        })?;
        let st = St {
            next_ent: meta.ents,
            next_hold: meta.holds,
            meta,
            reg: Rc::new(reg),
            dirty: BTreeSet::new(),
            wanted: Vec::new(),
        };
        Ok(DurableStore {
            s: Rc::new(Shared {
                log,
                run,
                config,
                st: RefCell::new(st),
                cache: RefCell::new(Caches::default()),
                watches: RefCell::new(BTreeMap::new()),
                next_watch: Cell::new(1),
            }),
            scope: Scope::all(),
            track: None,
            at: None,
        })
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

    fn node_in(&self, tx: &Tx, n: NodeId) -> Result<bool> {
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

    fn at_node(&self, tx: &Tx, n: NodeId) -> Result<()> {
        if self.node_in(tx, n)? { Ok(()) } else { Err(Error::NotFound) }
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
    fn writable(&self, tx: &Tx, n: NodeId, e: EntityId) -> Result<()> {
        if e.0 == 0 || e.0 >= self.s.st.borrow().next_ent {
            return Err(Error::NotFound);
        }
        if tx.fresh(e)? || tx.entity_in(&self.scope, n, e, tx.now_view())? {
            Ok(())
        } else {
            Err(Error::NotFound)
        }
    }

    fn view(&self, tx: &Tx) -> View {
        View::asof(self.at.unwrap_or(tx.meta.last))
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

/// The steps of a write: what changed, and where history before them was taken away.
fn settle(tx: &mut Tx, dirty: cells::Dirty, rewrites: cells::Rewrites) -> Result<()> {
    tx.derive(dirty)?;
    tx.rederive(rewrites)
}

fn mark(tx: &mut Tx, pos: u64, ent: Ent, node: NodeId, e: EntityId) {
    tx.put(keys::log(pos), ent.encode());
    tx.put(keys::mark(node, pos), Vec::new());
    tx.put(keys::epos(e, pos), Vec::new());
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
        Position(self.at.unwrap_or(self.s.st.borrow().meta.last))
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
        self.s.write(|tx| {
            let pos = tx.take_pos();
            let id = NodeId(tx.meta.next_node);
            tx.meta.next_node += 1;
            let sides = tx.add_node(id, parents, pos)?;
            tx.put(
                keys::log(pos),
                Ent::Node {
                    id,
                    parents: parents.to_vec(),
                }
                .encode(),
            );
            if parents.len() > 1 {
                let mut dirty = Vec::new();
                for s in sides {
                    for (k, _) in tx.all(&keys::nodecells(s))? {
                        let prefix = keys::nodecells(s).len();
                        let e = EntityId(u64_of(&k[prefix..prefix + 8])?);
                        dirty.push((e, comp_at(&k[prefix + 8..])?, id));
                    }
                }
                dirty.sort();
                dirty.dedup();
                tx.derive(dirty)?;
            }
            tx.report(&Step::Node(parents.to_vec()), vec![], pos)?;
            Ok(id)
        })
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
            for c in tx.children_of(node)? {
                if out.len() == limit {
                    break;
                }
                if after.is_some_and(|a| c <= a) || !self.node_in(tx, c)? {
                    continue;
                }
                out.push(c);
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
            (e, st.next_ent > st.meta.ents)
        };
        if reserve {
            let r = self.s.write(|tx| {
                tx.meta.ents = e + RESERVE;
                Ok(())
            });
            if let Err(err) = r {
                self.s.st.borrow_mut().next_ent = e;
                return Err(err);
            }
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
        self.s.write(|tx| {
            let step = Step::Touch {
                node: None,
                entity: None,
                comp: Some(c.clone()),
            };
            let probes = tx.probe(&step)?;
            let pos = tx.take_pos();
            let full = decl.retention == Retention::Full;
            tx.put(keys::decl(&c, pos), state::encode_decl(&decl));
            tx.put(keys::log(pos), Ent::Declare(c.clone()).encode());
            tx.declared = true;
            let mut rewrites = Vec::new();
            if !full {
                let mut cells = Vec::new();
                for (k, _) in tx.all(&keys::compes(&c))? {
                    let e = EntityId(u64_of(&k[k.len() - 8..])?);
                    for x in tx.sum(e)?.nodes(&c) {
                        cells.push((e, *x));
                    }
                }
                let mut plans = Vec::new();
                for (e, x) in &cells {
                    plans.push((*e, tx.current_plan(*e, &c, *x)?));
                }
                for (e, plan) in plans {
                    if let Some(lo) = tx.apply_current(&c, plan)? {
                        rewrites.push((e, Some(c.clone()), lo));
                    }
                }
            }
            tx.reindex(&c)?;
            tx.rederive(rewrites)?;
            tx.report(&step, probes, pos)?;
            tx.collect()?;
            Ok(Position(pos))
        })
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
        self.s.write(|tx| {
            let start = tx.meta.last + 1;
            for ch in &changes {
                let step = tx.step_of(node, ch)?;
                let probes = tx.probe(&step)?;
                let pos = tx.take_pos();
                let (dirty, rewrites) = tx.write(pos, node, ch)?;
                settle(tx, dirty, rewrites)?;
                tx.report(&step, probes, pos)?;
            }
            tx.collect()?;
            tx.keep_space(&wanted);
            tx.sweep()?;
            Ok(Position(start)..Position(tx.meta.last + 1))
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
        self.s.read(|tx| {
            self.at_node(tx, node)?;
            self.writable(tx, node, entity)
        })?;
        let c: Name = component.into();
        self.s.write(|tx| {
            let within = |p: &u64| (from.0..=to.0).contains(p);
            if tx.dels_at(entity, node)?.iter().any(|d| within(&d.0)) {
                return Err(Error::invalid("a delete of the entity lies in the run"));
            }
            let run: Vec<(u64, cells::Rec)> = tx
                .writes_at(entity, &c, node)?
                .into_iter()
                .filter(|w| within(&w.0))
                .collect();
            if run.len() < 2 {
                return Ok(None);
            }
            let mut keep = None;
            let mut paths: Vec<Path> = Vec::new();
            for (p, r) in &run {
                if tx.is_live(*p)? {
                    keep = Some(*p);
                    paths.push(r.path.clone());
                }
            }
            paths.dedup();
            if paths.len() > 1 {
                return Err(Error::invalid("a run squashes when its changes write one field"));
            }
            let fixed = match keep {
                Some(k) => {
                    let r = tx.rec(k)?.unwrap();
                    let (whole, ver) = r.result_at(u64::MAX).unwrap();
                    Some((k, r.path.clone(), whole.clone(), ver))
                }
                None => None,
            };
            let step = Step::Touch {
                node: Some(node),
                entity: Some(entity),
                comp: Some(c.clone()),
            };
            let probes = tx.probe(&step)?;
            let drop: BTreeSet<u64> = run.iter().map(|r| r.0).filter(|p| Some(*p) != keep).collect();
            tx.remove_recs(&drop)?;
            if let Some((k, at, whole, ver)) = fixed {
                tx.fix(k, at, whole, ver)?;
            }
            let pos = tx.take_pos();
            mark(
                tx,
                pos,
                Ent::Squash {
                    node,
                    entity,
                    comp: c.clone(),
                },
                node,
                entity,
            );
            settle(
                tx,
                vec![(entity, Some(c.clone()), node)],
                vec![(entity, Some(c.clone()), run[0].0)],
            )?;
            tx.report(&step, probes, pos)?;
            tx.collect()?;
            Ok(Some(Position(pos)))
        })
    }

    fn purge(&self, what: Purge) -> Result<Position> {
        self.need(Rights::REWRITE)?;
        let (mut gone_recs, gone_node) = self.s.read(|tx| {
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
        let scope_nodes = |tx: &Tx, x: NodeId| self.node_in(tx, x);
        self.s.write(|tx| {
            let mut markers: BTreeSet<u64> = BTreeSet::new();
            let mut gone_nodes: HashSet<NodeId> = HashSet::new();
            let mut forgotten: HashSet<(EntityId, NodeId)> = HashSet::new();
            let mut ents: BTreeMap<EntityId, u64> = BTreeMap::new();
            if let Purge::Entity(e) = &what {
                for (k, _) in tx.all(&keys::lents_all(*e))? {
                    let elem = u64_of(&k[k.len() - 8..])?;
                    let node = tx.item_node(elem)?;
                    if scope_nodes(tx, node)? {
                        forgotten.insert((*e, node));
                    }
                }
                for (k, _) in tx.all(&keys::eposes(*e))? {
                    let p = u64_of(&k[k.len() - 8..])?;
                    if let Some(Ent::Squash { node, .. } | Ent::Expired { node, .. }) = tx.ent(p)?
                        && scope_nodes(tx, node)?
                    {
                        markers.insert(p);
                    }
                }
            }
            let mut under = Vec::new();
            if let Some(n) = gone_node {
                under = tx.under(n)?;
                for x in &under {
                    gone_nodes.insert(*x);
                    for (k, _) in tx.all(&keys::nodecells(*x))? {
                        let prefix = keys::nodecells(*x).len();
                        let e = EntityId(u64_of(&k[prefix..prefix + 8])?);
                        let ps = match comp_at(&k[prefix + 8..])? {
                            Some(c) => tx.writes_at(e, &c, *x)?,
                            None => tx.dels_at(e, *x)?,
                        };
                        gone_recs.extend(ps.into_iter().map(|w| w.0));
                    }
                    for (k, _) in tx.all(&keys::marks(*x))? {
                        markers.insert(u64_of(&k[k.len() - 8..])?);
                    }
                    markers.insert(tx.made(*x)?);
                }
            }
            for p in &gone_recs {
                if let Some(r) = tx.rec(*p)? {
                    forgotten.insert((r.entity, r.node));
                    let lo = ents.entry(r.entity).or_insert(*p);
                    *lo = (*lo).min(*p);
                }
            }
            if let Purge::Entity(e) = &what {
                ents.entry(*e).or_insert(u64::MAX);
            }
            let mut held_at: Vec<(NodeId, EntityId)> = Vec::new();
            for x in &under {
                for (k, _) in tx.all(&keys::xcells(*x))? {
                    held_at.push((*x, EntityId(u64_of(&k[k.len() - 8..])?)));
                }
            }
            tx.remove_recs(&gone_recs)?;
            for p in &markers {
                if let Some(Ent::Squash { node, entity, .. } | Ent::Expired { node, entity, .. }) = tx.ent(*p)? {
                    tx.del(keys::mark(node, *p));
                    tx.del(keys::epos(entity, *p));
                }
                tx.del(keys::log(*p));
            }
            if !under.is_empty() {
                tx.remove_nodes(&under)?;
                tx.cleared_graph = true;
            }
            for e in ents.keys() {
                tx.replay_entity(*e)?;
            }
            let pos = tx.take_pos();
            tx.put(keys::log(pos), Ent::Reset.encode());
            tx.report(&Step::Reset, vec![], pos)?;
            for (x, e) in &held_at {
                for c in tx.comps_of(*e)? {
                    tx.derive_cell(*e, &c, *x)?;
                }
                tx.forget_cell(*e, *x)?;
            }
            let mut rewrites = Vec::new();
            for (e, lo) in &ents {
                rewrites.push((*e, None, (*lo).min(pos)));
            }
            tx.rederive(rewrites)?;
            let mut forget: BTreeSet<EntityId> = ents.keys().copied().collect();
            forget.extend(held_at.iter().map(|h| h.1));
            for e in &forget {
                let gone = |tx: &Tx, c: &str, x: NodeId| -> Result<bool> {
                    if gone_nodes.contains(&x) {
                        return Ok(true);
                    }
                    if !forgotten.contains(&(*e, x)) {
                        return Ok(false);
                    }
                    Ok(!tx.cell_nodes(*e, c)?.contains(&x))
                };
                tx.forget_rows(*e, &gone)?;
            }
            for e in ents.keys() {
                tx.drop_comps(*e)?;
                for (k, v) in tx.all(&keys::recent(*e))? {
                    tx.release_record(u64_of(&k[k.len() - 8..])?, u64_of(&v)?)?;
                    tx.del(k);
                }
            }
            tx.collect()?;
            Ok(Position(pos))
        })
    }

    fn expire(&self, now: Time) -> Result<Option<Span<Position>>> {
        if !self.whole() || self.scope.rights != Rights::ALL {
            return Err(Error::Denied);
        }
        self.s.write(|tx| {
            let old = tx.meta.now;
            tx.meta.now = old.max(now);
            let to = keys::K::t(keys::EXPIRING).u(tx.meta.now.0 + 1).k();
            let mut due: Vec<u64> = Vec::new();
            for (k, _) in tx.scan(&[keys::EXPIRING], &to, usize::MAX, false)? {
                due.push(u64_of(&k[9..17])?);
            }
            due.sort();
            let start = tx.meta.last + 1;
            for p in due {
                let Some(r) = tx.rec(p)? else { continue };
                let comp = r.comp.clone().unwrap();
                let step = Step::Touch {
                    node: Some(r.node),
                    entity: Some(r.entity),
                    comp: Some(comp.clone()),
                };
                let probes = tx.probe(&step)?;
                tx.remove_recs(&[p].into())?;
                let pos = tx.take_pos();
                mark(
                    tx,
                    pos,
                    Ent::Expired {
                        node: r.node,
                        entity: r.entity,
                        comp: comp.clone(),
                    },
                    r.node,
                    r.entity,
                );
                settle(
                    tx,
                    vec![(r.entity, Some(comp.clone()), r.node)],
                    vec![(r.entity, Some(comp), p)],
                )?;
                tx.report(&step, probes, pos)?;
            }
            let now = tx.meta.now;
            tx.passed(old, now)?;
            tx.collect()?;
            Ok((tx.meta.last >= start).then(|| Position(start)..Position(tx.meta.last + 1)))
        })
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
        self.s.write(|tx| {
            let more = tx.build(steps, &wanted)?;
            tx.sweep()?;
            Ok(more)
        })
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
        if since.0 > self.s.st.borrow().meta.last {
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
            w.upto = tx.meta.last;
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
        self.s.write(|tx| {
            let h = tx.put_blob(bytes, until)?;
            tx.collect()?;
            Ok(h)
        })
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
        self.s.read(|tx| Ok(tx.blob_rec(&hash)?.map(|b| Arc::from(b.bytes))))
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
        let r = self.s.write(|tx| {
            if id >= tx.meta.holds {
                tx.meta.holds = id + RESERVE;
            }
            tx.new_hold(HoldId(id), kind, data, until)?;
            tx.collect()
        });
        if let Err(e) = r {
            self.s.st.borrow_mut().next_hold = id;
            return Err(e);
        }
        Ok(HoldId(id))
    }

    fn keep(&self, what: Kept, until: Time) -> Result<()> {
        self.need(Rights::WRITE)?;
        self.s.write(|tx| tx.keep_until(what, until, &self.scope.components))
    }

    fn releases(&self, kind: &str) -> Result<Vec<(HoldId, Value)>> {
        self.need(Rights::WRITE)?;
        self.comp_in(kind)?;
        self.s.read(|tx| tx.releases(kind))
    }

    fn released(&self, kind: &str, hold: HoldId) -> Result<()> {
        self.need(Rights::WRITE)?;
        self.comp_in(kind)?;
        self.s.write(|tx| {
            if tx.remove_hold(kind, hold)? {
                Ok(())
            } else {
                Err(Error::NotFound)
            }
        })
    }
}

impl<L: Log> DurableStore<L> {
    /// Readies a query's indexes: marks those it reads used and starts building those it lacks. A start or a drop
    /// is written at once, a use with the next write.
    fn prepare(&self, cond: &Cond, order: &[Sort]) -> Result<bool> {
        let mut wanted = Vec::new();
        let ready = self.s.exec(|tx| {
            let (ready, changed) = tx.prepare(cond, order, &mut wanted)?;
            Ok((ready, changed))
        })?;
        self.s.st.borrow_mut().wanted = wanted;
        Ok(ready)
    }
}

fn comp_at(b: &[u8]) -> Result<Option<Name>> {
    match b.first() {
        Some(0) => Ok(None),
        Some(1) => {
            let mut at = 1;
            let n = codec::get_esc(b, &mut at)?;
            Ok(Some(Name::from(
                std::str::from_utf8(&n).map_err(|_| codec::corrupt("a name"))?,
            )))
        }
        _ => Err(codec::corrupt("a cell's component")),
    }
}

impl Tx<'_> {
    /// The changes that made the component's value at the node, along its ancestry, newest first, before `before`.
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
        let mut ps: Vec<(u64, cells::Rec)> = Vec::new();
        for x in self.cell_nodes(e, c)? {
            if self.is_ancestor(x, node)? {
                ps.extend(self.newest(e, c, x, hi, limit)?);
            }
        }
        ps.sort_by_key(|p| std::cmp::Reverse(p.0));
        ps.truncate(limit);
        ps.into_iter()
            .map(|(p, r)| {
                let result = match (&r.how, r.result_at(v.at)) {
                    (How::Delete, _) | (_, None) => None,
                    (_, Some((val, ver))) => {
                        Some(rules::field(&self.shape(c, val, ver, v.at)?, &r.path).clone()).filter(|x| *x != Value::Nil)
                    }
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

    /// Takes the components the entity no longer has a change to off its lists, and the entity once it has none.
    fn drop_comps(&mut self, e: EntityId) -> Result<()> {
        let mut sum = (*self.sum(e)?).clone();
        for (c, ns) in &sum.comps {
            if ns.is_empty() {
                self.del(keys::compe(c, e));
            }
        }
        sum.comps.retain(|c| !c.1.is_empty());
        if sum.is_empty() {
            self.del(keys::ent(e));
        }
        self.put_sum(e, sum);
        Ok(())
    }

    /// Deletes every row the entity had at a node that is gone, with their history.
    fn forget_cell(&mut self, e: EntityId, x: NodeId) -> Result<()> {
        let ids: Vec<u64> = self.reg.ix.keys().copied().collect();
        for id in ids {
            for (k, _) in self.back(id, e, x)? {
                self.del(keys::row(id, &k, e, x));
            }
            self.del(keys::back(id, e, x));
            let prefix = keys::rhists(id, e, x);
            for (k, _) in self.all(&prefix)? {
                let from = u64_of(&k[prefix.len()..prefix.len() + 8])?;
                let key = k[prefix.len() + 8..].to_vec();
                self.del(keys::hist(id, &key, e, x, from));
                self.del(k);
            }
        }
        self.del(keys::xcell(x, e));
        self.del(keys::exnode(e, x));
        Ok(())
    }
}
