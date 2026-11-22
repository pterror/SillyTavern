//! The store on the engine against the model, call by call: the suite's random operations run on both, and every
//! answer but a watch's events must be the same. The engine store's events go to the suite's checks. The store gives
//! a position to every write, the model only to what changes history, so the store's positions are read through
//! which of them holds each of the model's ([`common::Positions`]).

mod common;

use std::cell::RefCell;
use std::ops::Range as Span;
use std::rc::Rc;
use std::sync::Arc;

use st_core_store::durable::DurableStore;
use st_core_store::model::ModelStore;
use st_core_store::*;

struct Pair {
    a: ModelStore,
    b: DurableStore<common::EngineLog>,
    ps: Rc<RefCell<common::Positions>>,
    /// The model's position a handle from [`Store::at`] reads as of.
    at: Option<Position>,
}

impl Pair {
    fn with(&self, a: ModelStore, b: DurableStore<common::EngineLog>, at: Option<Position>) -> Pair {
        Pair {
            a,
            b,
            ps: self.ps.clone(),
            at,
        }
    }

    /// Runs a write on both, pairing the positions it took on each.
    fn write<A, B>(&self, fa: impl FnOnce(&ModelStore) -> A, fb: impl FnOnce(&DurableStore<common::EngineLog>) -> B) -> (A, B) {
        let (m0, s0) = (self.a.position().0, self.b.position().0);
        let a = fa(&self.a);
        let b = fb(&self.b);
        let (m1, s1) = (self.a.position().0, self.b.position().0);
        if m1 > m0 {
            assert!(s1 - s0 >= m1 - m0, "a write took fewer positions on the store than on the model");
            self.ps.borrow_mut().pair(m0, m1, s1);
        }
        (a, b)
    }

    fn to_store(&self, p: Position) -> Position {
        Position(self.ps.borrow().to_store(p.0))
    }

    fn to_model(&self, p: Position) -> Position {
        Position(self.ps.borrow().to_model(p.0))
    }

    fn span(&self, s: &Span<Position>) -> Span<Position> {
        self.ps.borrow().span(s)
    }

    fn entries(&self, es: Result<Vec<Entry>>) -> Result<Vec<Entry>> {
        es.map(|es| {
            es.into_iter()
                .map(|mut e| {
                    e.position = self.to_model(e.position);
                    e
                })
                .collect()
        })
    }
}

fn same<T: PartialEq + std::fmt::Debug>(what: &str, a: T, b: T) -> T {
    assert_eq!(b, a, "the engine store (left) and the model (right) differ on {what}");
    b
}

impl Store for Pair {
    fn scope(&self) -> &Scope {
        self.b.scope()
    }
    fn narrow(&self, n: Narrow) -> Result<Self> {
        match (self.a.narrow(n.clone()), self.b.narrow(n.clone())) {
            (Ok(a), Ok(b)) => Ok(self.with(a, b, self.at)),
            (a, b) => Err(same(&format!("narrow {n:?}"), a.err(), b.err()).unwrap()),
        }
    }
    fn position(&self) -> Position {
        let b = match self.at {
            Some(p) => {
                same("position", self.to_store(p), self.b.position());
                p
            }
            None => self.to_model(self.b.position()),
        };
        same("position", self.a.position(), b)
    }
    fn at(&self, p: Position) -> Result<Self> {
        let sp = if p > self.a.position() {
            Position(self.b.position().0 + 1)
        } else {
            self.to_store(p)
        };
        match (self.a.at(p), self.b.at(sp)) {
            (Ok(a), Ok(b)) => Ok(self.with(a, b, Some(p))),
            (a, b) => Err(same("at", a.err(), b.err()).unwrap()),
        }
    }
    fn node(&self, parents: &[NodeId]) -> Result<NodeId> {
        let (a, b) = self.write(|a| a.node(parents), |b| b.node(parents));
        same(&format!("node {parents:?}"), a, b)
    }
    fn parents(&self, n: NodeId) -> Result<Vec<NodeId>> {
        same("parents", self.a.parents(n), self.b.parents(n))
    }
    fn children(&self, n: NodeId, after: Option<NodeId>, limit: usize) -> Result<Vec<NodeId>> {
        same(
            "children",
            self.a.children(n, after, limit),
            self.b.children(n, after, limit),
        )
    }
    fn entity(&self) -> Result<EntityId> {
        let (a, b) = self.write(|a| a.entity(), |b| b.entity());
        same("entity", a, b)
    }
    fn declare(&self, c: &str, d: Decl) -> Result<Position> {
        let (a, b) = { let d2 = d.clone(); self.write(|a| a.declare(c, d2), |b| b.declare(c, d)) };
        same(&format!("declare {c}"), a, b.map(|p| self.to_model(p)))
    }
    fn apply(&self, n: NodeId, ch: Vec<Change>) -> Result<Span<Position>> {
        let what = format!("apply at {n:?} {ch:?}");
        let theirs: Vec<Change> = ch.iter().map(|c| self.ps.borrow().change(c)).collect();
        let (a, b) = self.write(|a| a.apply(n, ch.clone()), |b| b.apply(n, theirs));
        same(&what, a, b.map(|s| self.span(&s)))
    }
    fn squash(&self, n: NodeId, e: EntityId, c: &str, from: Position, to: Position) -> Result<Option<Position>> {
        let (f, t) = (Position(self.ps.borrow().exact(from.0)), Position(self.ps.borrow().exact(to.0)));
        let (a, b) = self.write(|a| a.squash(n, e, c, from, to), |b| b.squash(n, e, c, f, t));
        same("squash", a, b.map(|p| p.map(|p| self.to_model(p))))
    }
    fn purge(&self, w: Purge) -> Result<Position> {
        let theirs = match &w {
            Purge::Change(p) => Purge::Change(Position(self.ps.borrow().exact(p.0))),
            w => w.clone(),
        };
        let (a, b) = self.write(|a| a.purge(w.clone()), |b| b.purge(theirs));
        same(&format!("purge {w:?}"), a, b.map(|p| self.to_model(p)))
    }
    fn expire(&self, now: Time) -> Result<Option<Span<Position>>> {
        let (a, b) = self.write(|a| a.expire(now), |b| b.expire(now));
        same("expire", a, b.map(|s| s.map(|s| self.span(&s))))
    }
    fn get(&self, n: NodeId, e: EntityId, c: &str) -> Result<Got> {
        same(
            &format!("get {n:?} {e:?} {c}"),
            self.a.get(n, e, c),
            self.b.get(n, e, c),
        )
    }
    fn components(&self, n: NodeId, e: EntityId) -> Result<Vec<(Name, Got)>> {
        same("components", self.a.components(n, e), self.b.components(n, e))
    }
    fn history(&self, n: NodeId, e: EntityId, c: &str, before: Option<Position>, limit: usize) -> Result<Vec<Entry>> {
        let theirs = before.map(|p| Position(self.ps.borrow().before(p.0)));
        same(
            &format!("history {n:?} {e:?} {c}"),
            self.a.history(n, e, c, before, limit),
            self.entries(self.b.history(n, e, c, theirs, limit)),
        )
    }
    fn query(&self, n: NodeId, cond: &Cond, order: &[Sort], cursor: Option<&Cursor>, limit: usize) -> Result<Page> {
        same(
            &format!("query at {n:?} {cond:?} by {order:?} after {cursor:?}"),
            self.a.query(n, cond, order, cursor, limit),
            self.b.query(n, cond, order, cursor, limit),
        )
    }
    /// Builds step through the entities a store knows, which the model forgets only when a purge rebuilds its
    /// maps: each is built on until neither is building.
    fn build(&self, steps: usize) -> Result<bool> {
        let (a, b) = self.write(|a| a.build(steps), |b| b.build(steps));
        Ok(a? | b?)
    }
    fn built(&self) -> Vec<Built> {
        same("built", self.a.built(), self.b.built())
    }
    fn list(&self, n: NodeId, c: &str, l: &Value, from: usize, limit: usize) -> Result<Vec<EntityId>> {
        same(
            &format!("list {l:?} at {n:?}"),
            self.a.list(n, c, l, from, limit),
            self.b.list(n, c, l, from, limit),
        )
    }
    fn rank(&self, n: NodeId, c: &str, l: &Value, e: EntityId) -> Result<Option<usize>> {
        same("rank", self.a.rank(n, c, l, e), self.b.rank(n, c, l, e))
    }
    fn count(&self, n: NodeId, c: &str, l: &Value) -> Result<usize> {
        same(
            &format!("count {l:?} at {n:?}"),
            self.a.count(n, c, l),
            self.b.count(n, c, l),
        )
    }
    fn tracking(&self) -> Self {
        self.with(self.a.tracking(), self.b.tracking(), self.at)
    }
    fn ranges(&self) -> Vec<Range> {
        same("ranges", self.a.ranges(), self.b.ranges())
    }
    fn watch(&self, r: Vec<Range>, since: Position) -> Result<WatchId> {
        let theirs = if since > self.a.position() {
            Position(self.b.position().0 + 1)
        } else {
            self.to_store(since)
        };
        same("watch", self.a.watch(r.clone(), since), self.b.watch(r, theirs))
    }
    fn events(&self, w: WatchId) -> Result<Vec<Event>> {
        let _ = self.a.events(w);
        self.b.events(w).map(|es| {
            es.into_iter()
                .map(|mut e| {
                    e.position = self.to_model(e.position);
                    e
                })
                .collect()
        })
    }
    fn unwatch(&self, w: WatchId) -> Result<()> {
        same("unwatch", self.a.unwatch(w), self.b.unwatch(w))
    }
    fn put_blob(&self, bytes: &[u8], until: Time) -> Result<Hash> {
        let (a, b) = self.write(|a| a.put_blob(bytes, until), |b| b.put_blob(bytes, until));
        same("put_blob", a, b)
    }
    fn blob(&self, n: NodeId, e: EntityId, c: &str, h: Hash) -> Result<Option<Arc<[u8]>>> {
        same("blob", self.a.blob(n, e, c, h), self.b.blob(n, e, c, h))
    }
    fn hold(&self, kind: &str, data: Value, until: Time) -> Result<HoldId> {
        let (a, b) = { let d2 = data.clone(); self.write(|a| a.hold(kind, d2, until), |b| b.hold(kind, data, until)) };
        same("hold", a, b)
    }
    fn keep(&self, what: Kept, until: Time) -> Result<()> {
        let (a, b) = self.write(|a| a.keep(what, until), |b| b.keep(what, until));
        same("keep", a, b)
    }
    fn releases(&self, kind: &str) -> Result<Vec<(HoldId, Value)>> {
        same("releases", self.a.releases(kind), self.b.releases(kind))
    }
    fn released(&self, kind: &str, h: HoldId) -> Result<()> {
        let (a, b) = self.write(|a| a.released(kind, h), |b| b.released(kind, h));
        same("released", a, b)
    }
}

fn open(run: Rc<dyn Run>, config: Config) -> Pair {
    Pair {
        a: ModelStore::with(run.clone(), config),
        b: common::fresh(run, config, None),
        ps: Rc::new(RefCell::new(common::Positions::default())),
        at: None,
    }
}

st_core_store::store_suite!(open);
