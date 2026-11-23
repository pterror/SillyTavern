//! The store on the engine against the model, call by call: the suite's random operations run on both, and every
//! answer but a watch's events must be the same. The engine store's events go to the suite's checks.

mod common;

use std::ops::Range as Span;
use std::rc::Rc;
use std::sync::Arc;

use st_core_store::durable::DurableStore;
use st_core_store::model::ModelStore;
use st_core_store::*;

struct Pair {
    a: ModelStore,
    b: DurableStore<common::EngineLog>,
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
            (Ok(a), Ok(b)) => Ok(Pair { a, b }),
            (a, b) => Err(same(&format!("narrow {n:?}"), a.err(), b.err()).unwrap()),
        }
    }
    fn position(&self) -> Position {
        same("position", self.a.position(), self.b.position())
    }
    fn at(&self, p: Position) -> Result<Self> {
        match (self.a.at(p), self.b.at(p)) {
            (Ok(a), Ok(b)) => Ok(Pair { a, b }),
            (a, b) => Err(same("at", a.err(), b.err()).unwrap()),
        }
    }
    fn node(&self, parents: &[NodeId]) -> Result<NodeId> {
        same(&format!("node {parents:?}"), self.a.node(parents), self.b.node(parents))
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
        same("entity", self.a.entity(), self.b.entity())
    }
    fn declare(&self, c: &str, d: Decl) -> Result<Position> {
        same(
            &format!("declare {c}"),
            self.a.declare(c, d.clone()),
            self.b.declare(c, d),
        )
    }
    fn apply(&self, n: NodeId, ch: Vec<Change>) -> Result<Span<Position>> {
        let what = format!("apply at {n:?} {ch:?}");
        same(&what, self.a.apply(n, ch.clone()), self.b.apply(n, ch))
    }
    fn squash(&self, n: NodeId, e: EntityId, c: &str, from: Position, to: Position) -> Result<Option<Position>> {
        same(
            "squash",
            self.a.squash(n, e, c, from, to),
            self.b.squash(n, e, c, from, to),
        )
    }
    fn purge(&self, w: Purge) -> Result<Position> {
        same(&format!("purge {w:?}"), self.a.purge(w.clone()), self.b.purge(w))
    }
    fn expire(&self, now: Time) -> Result<Option<Span<Position>>> {
        same("expire", self.a.expire(now), self.b.expire(now))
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
        same(
            &format!("history {n:?} {e:?} {c}"),
            self.a.history(n, e, c, before, limit),
            self.b.history(n, e, c, before, limit),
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
        Ok(self.a.build(steps)? | self.b.build(steps)?)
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
        Pair {
            a: self.a.tracking(),
            b: self.b.tracking(),
        }
    }
    fn ranges(&self) -> Vec<Range> {
        same("ranges", self.a.ranges(), self.b.ranges())
    }
    fn watch(&self, r: Vec<Range>, since: Position) -> Result<WatchId> {
        same("watch", self.a.watch(r.clone(), since), self.b.watch(r, since))
    }
    fn events(&self, w: WatchId) -> Result<Vec<Event>> {
        let _ = self.a.events(w);
        self.b.events(w)
    }
    fn unwatch(&self, w: WatchId) -> Result<()> {
        same("unwatch", self.a.unwatch(w), self.b.unwatch(w))
    }
    fn put_blob(&self, bytes: &[u8], until: Time) -> Result<Hash> {
        same("put_blob", self.a.put_blob(bytes, until), self.b.put_blob(bytes, until))
    }
    fn blob(&self, n: NodeId, e: EntityId, c: &str, h: Hash) -> Result<Option<Arc<[u8]>>> {
        same("blob", self.a.blob(n, e, c, h), self.b.blob(n, e, c, h))
    }
    fn hold(&self, kind: &str, data: Value, until: Time) -> Result<HoldId> {
        same(
            "hold",
            self.a.hold(kind, data.clone(), until),
            self.b.hold(kind, data, until),
        )
    }
    fn keep(&self, what: Kept, until: Time) -> Result<()> {
        same("keep", self.a.keep(what, until), self.b.keep(what, until))
    }
    fn releases(&self, kind: &str) -> Result<Vec<(HoldId, Value)>> {
        same("releases", self.a.releases(kind), self.b.releases(kind))
    }
    fn released(&self, kind: &str, h: HoldId) -> Result<()> {
        same("released", self.a.released(kind, h), self.b.released(kind, h))
    }
}

fn open(run: Rc<dyn Run>, config: Config) -> Pair {
    Pair {
        a: ModelStore::with(run.clone(), config),
        b: common::fresh(run, config, None),
    }
}

st_core_store::store_suite!(open);
