//! What a store is: the operations every implementation gives, with the rules they keep.
//!
//! # History
//!
//! Nodes form a graph; a node may have several parents (a merge). A change writes a component, or one field of it,
//! at a node; it holds at that node and under it. The value at node `n` is what its parent gives (its parents merged,
//! at a merge), with the changes made at `n` written over it in position order, each at its field (an entity's
//! delete removes each of its components).
//!
//! At a merge, what each parent's side changed since the history all parents share is what can disagree, and only
//! at the fields it changed: changes to different fields merge, and where sides changed the same field (or one
//! changed a field inside what another wrote whole) to different values, that part keeps every side
//! ([`Got::Fields`], or [`Got::Sides`] for the whole value, sides by parent order, equal values once) until a change
//! at or under the merge writes it. A field change inside a part that disagrees is refused ([`Error::Conflict`]); a
//! change that writes the whole part is given every side.
//!
//! A change's result is its change function run on the value at its node just before its position, so a revert,
//! or a purge, re-runs every later change that read what it took away. A change whose result is fixed (a squashed
//! run, a component keeping only its current value) is not re-run. A change that can't run (its function fails,
//! or a field change meets a conflict) refuses the whole write it is part of, including a revert or purge that
//! would re-run it.
//!
//! # Positions
//!
//! Every write gets positions from one counter: nodes, changes, reverts, declarations, squashes, purges and
//! expiries. Positions only grow; the changes of one [`Store::apply`] are consecutive. Every read is of the
//! store as of [`Store::position`].
//!
//! # Scopes
//!
//! Every handle has a [`Scope`]. A node, entity or component outside it reads as absent and can't be written;
//! a node outside it is [`Error::NotFound`], the same as one that doesn't exist.

use std::fmt;
use std::ops::Range as Span;
use std::sync::Arc;

pub use st_core_value::{Fail, Outcome, Value};

/// A place in the store's log.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct Position(pub u64);

/// A time given by whoever holds a clock; the store reads none. Milliseconds since the epoch, by convention.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct Time(pub u64);

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct NodeId(pub u64);

/// An entity's id. Inside a value an id is a number ([`EntityId::value`]); ids stay below 2^53.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct EntityId(pub u64);

impl EntityId {
    pub fn value(self) -> Value {
        Value::Num(self.0 as f64)
    }

    pub fn from_value(v: &Value) -> Option<EntityId> {
        match v {
            Value::Num(n) if *n >= 0.0 && n.fract() == 0.0 && *n < 9_007_199_254_740_992.0 => Some(EntityId(*n as u64)),
            _ => None,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct HoldId(pub u64);

/// A blob's content id: the BLAKE3 hash of its bytes. Inside a value a blob is named `{"$blob": <hash bytes>}`.
#[derive(Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct Hash(pub [u8; 32]);

impl fmt::Debug for Hash {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        for b in &self.0[..6] {
            write!(f, "{b:02x}")?;
        }
        f.write_str("…")
    }
}

/// A component's name, or a hold's kind. A name covers itself and the names under it (`a` covers `a.b`).
pub type Name = Arc<str>;

/// A change function, schema reader, computed key or condition operator, as the store keeps it: a durable id the
/// [`Run`] it was opened with resolves to a module's export. The store never looks inside.
#[derive(Clone, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct Func(pub Arc<[u8]>);

impl Func {
    pub fn new(id: &str) -> Func {
        Func(id.as_bytes().into())
    }
}

impl fmt::Debug for Func {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "func:{}", String::from_utf8_lossy(&self.0))
    }
}

/// What a store needs from the kernel: run a module's function in deterministic mode.
///
/// The store calls it with these arguments:
/// - a change function: `(old, arg)`, where `old` is nil for an absent value; at a value merged branches disagree
///   on, `(nil, arg, sides)` with `sides` a list (nil for an absent side). It returns the new value; nil removes.
/// - a schema's reader: `(value, version)`, the value as stored and the schema version it was written under; it
///   returns the value in the current shape.
/// - a computed key: `(value)`, returning the key.
/// - a condition operator: `(value, arg)`, returning a boolean.
pub trait Run {
    fn run(&self, func: &Func, args: &[Value]) -> Outcome;
}

/// A path of map keys into a component's value; empty for the whole value.
pub type Path = Arc<[Name]>;

pub fn path(keys: &[&str]) -> Path {
    keys.iter().map(|k| Name::from(*k)).collect()
}

/// One write of a [`Store::apply`].
#[derive(Clone, Debug, PartialEq)]
pub enum Change {
    /// Runs `func` on the component's value (or on the field at `field`, inside a map) with `arg`. `expires` is
    /// given exactly when the component's retention is [`Retention::Expiring`].
    Write {
        entity: EntityId,
        component: Name,
        field: Path,
        func: Func,
        arg: Value,
        expires: Option<Time>,
    },
    /// Removes every component of the entity at the node; undone by reverting it.
    Delete { entity: EntityId },
    /// Undoes the write, delete or revert at `position`, wherever it was made, re-running what came after it. A
    /// write, delete or revert holds while no revert of it holds; only one that holds can be reverted.
    Revert { position: Position },
}

/// A component's value at a node.
#[derive(Clone, Debug, PartialEq)]
pub enum Got {
    Absent,
    One(Value),
    /// Merged branches disagree on the whole value: each side, nil for an absent one.
    Sides(Vec<Value>),
    /// Merged branches disagree on parts of the value: what they agree on, without those parts, and each part's
    /// sides (nil for an absent one), by path.
    Fields {
        value: Value,
        conflicts: Vec<(Path, Vec<Value>)>,
    },
}

impl Got {
    /// The whole value once for each side (where parts disagree, the k-th takes each part's k-th side); none when
    /// absent.
    pub fn sides(&self) -> Vec<Value> {
        match self {
            Got::Absent => vec![],
            Got::One(v) => vec![v.clone()],
            Got::Sides(s) => s.clone(),
            Got::Fields { value, conflicts } => crate::rules::Merged {
                value: value.clone(),
                conflicts: conflicts.clone(),
            }
            .variants(),
        }
    }

    pub fn one(&self) -> Option<&Value> {
        match self {
            Got::One(v) => Some(v),
            _ => None,
        }
    }
}

/// How a component keeps its history.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum Retention {
    /// Every change is kept, and can be reverted.
    #[default]
    Full,
    /// A node keeps only its latest value, whole: a change leaves one fixed write of the value at the node.
    Current,
    /// As `Current`, and each value is removed by [`Store::expire`] once its time has passed.
    Expiring,
}

/// What a module declares for a component it owns.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Decl {
    pub retention: Retention,
    pub schema: Option<Schema>,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Schema {
    /// Never lower than the version in force.
    pub version: u32,
    /// Reads a value written under an older version into the current shape; stored data is never rewritten.
    pub reads: Option<Func>,
    pub indexes: Vec<Index>,
}

/// Where a key comes from: a field of the (current-shape) value, or a function of it.
#[derive(Clone, Debug, PartialEq)]
pub enum Key {
    Path(Path),
    Computed(Func),
    /// A module operator's answer for one argument: what a condition with that operator is indexed by.
    Op {
        func: Func,
        arg: Value,
    },
}

/// An index a schema declares. A query can't name one: the store uses what covers it ([`crate::rules::covered`]).
#[derive(Clone, Debug, PartialEq)]
pub enum Index {
    /// By one key's value: covers `=`, `in` and comparisons on it. A value with the component but not the field
    /// is indexed as nil.
    Ordered(Key),
    /// By several keys in turn: covers `=` on a prefix of them followed by `=`, `in` or a comparison on the next.
    Composite(Vec<Key>),
    /// The ids a key holds (a list of ids, or one): covers `to`.
    Relation(Key),
    /// The words of a text key: covers `words`.
    Text(Key),
    /// Entities in an order (their keys in it, then their ids): serves that order. The store builds one for an
    /// order no other index serves; its keys may be on any components.
    Order(Vec<Sort>),
    /// An ordered list: an entity is in the list named by the value at `list`, placed directly after the entity
    /// whose id is at `after` (first when there is none, last when that entity isn't in the list where the change
    /// is made). A place, once taken, holds until the entity's value at that node changes its list or `after`.
    List { list: Path, after: Path },
}

/// The condition language: one form for queries, scopes and anything that selects entities.
///
/// A condition holds for an entity at a node. A field's condition holds when any side of the component's value
/// does; an absent component satisfies none (so `not` of one does).
#[derive(Clone, Debug, PartialEq)]
pub enum Cond {
    Has(Name),
    Is(EntityId),
    Eq(Field, Value),
    Cmp(Field, Ordering, Value),
    In(Field, Vec<Value>),
    /// The field holds the id (a list of ids, or one).
    To(Field, EntityId),
    /// The field is text holding every word of this text ([`crate::rules::words`]).
    Words(Field, String),
    All(Vec<Cond>),
    Any(Vec<Cond>),
    Not(Box<Cond>),
    /// A module-defined operator, checked by that module on the component's value.
    Op {
        component: Name,
        func: Func,
        arg: Value,
    },
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum Ordering {
    Lt,
    Le,
    Gt,
    Ge,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Field {
    pub component: Name,
    pub key: Key,
}

impl Field {
    pub fn at(component: &str, keys: &[&str]) -> Field {
        Field {
            component: component.into(),
            key: Key::Path(path(keys)),
        }
    }
}

/// One key of a query's order.
#[derive(Clone, Debug, PartialEq)]
pub struct Sort {
    pub field: Field,
    pub desc: bool,
}

impl Sort {
    pub fn asc(field: Field) -> Sort {
        Sort { field, desc: false }
    }

    pub fn desc(field: Field) -> Sort {
        Sort { field, desc: true }
    }
}

/// Where a query's next page starts: the last row it gave, so writes between pages don't move it.
#[derive(Clone, Debug, PartialEq)]
pub struct Cursor(pub Value);

/// A page of a query: matching entities, each once, in the query's order, every page full but the last. With
/// `next`, there is more.
#[derive(Clone, Debug, PartialEq)]
pub struct Page {
    pub rows: Vec<EntityId>,
    pub next: Option<Cursor>,
}

/// What a handle may do, besides read.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Rights(pub u8);

impl Rights {
    pub const NONE: Rights = Rights(0);
    pub const READ: Rights = Rights(1);
    /// Make nodes, entities and changes; put blobs and holds.
    pub const WRITE: Rights = Rights(2);
    /// Squash and purge: take history away.
    pub const REWRITE: Rights = Rights(4);
    /// Declare retention and schemas.
    pub const DECLARE: Rights = Rights(8);
    pub const ALL: Rights = Rights(15);

    pub fn has(self, r: Rights) -> bool {
        self.0 & r.0 == r.0
    }
}

impl std::ops::BitOr for Rights {
    type Output = Rights;
    fn bitor(self, o: Rights) -> Rights {
        Rights(self.0 | o.0)
    }
}

/// Which nodes, components and entities a handle reaches, and with what rights.
#[derive(Clone, Debug, PartialEq)]
pub struct Scope {
    /// These nodes and everything under them; `None` for every node (and the right to make new roots).
    pub nodes: Option<Vec<NodeId>>,
    /// These names and the names under them; `None` for every component.
    pub components: Option<Vec<Name>>,
    /// The entities this condition holds for at the node they are reached at; `None` for every entity. An entity
    /// no change has ever been made to is in reach of a handle that may write, so a handle can fill what it makes.
    pub entities: Option<Cond>,
    pub rights: Rights,
}

impl Scope {
    pub fn all() -> Scope {
        Scope {
            nodes: None,
            components: None,
            entities: None,
            rights: Rights::ALL,
        }
    }
}

/// A narrower scope asked of a handle: each part given replaces the handle's own, and must be within it; the
/// entity condition is added to the handle's.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Narrow {
    pub nodes: Option<Vec<NodeId>>,
    pub components: Option<Vec<Name>>,
    pub entities: Option<Cond>,
    pub rights: Option<Rights>,
}

/// What a purge removes, with no record left of it.
#[derive(Clone, Debug, PartialEq)]
pub enum Purge {
    /// One write or delete, with the reverts of it.
    Change(Position),
    /// Every change to the entity, at the nodes in scope.
    Entity(EntityId),
    /// The node, every node under it and every change at them.
    Node(NodeId),
}

/// One change in a component's history at a node.
#[derive(Clone, Debug, PartialEq)]
pub struct Entry {
    pub position: Position,
    pub node: NodeId,
    pub made: Made,
    /// What the change wrote at its field (the whole value, for a change to all of it); none for a removal.
    pub result: Option<Value>,
    pub reverted: bool,
}

#[derive(Clone, Debug, PartialEq)]
pub enum Made {
    Write {
        field: Path,
        func: Func,
        arg: Value,
    },
    /// A squashed run (at the field its changes wrote), or the whole value of a component keeping only its current
    /// one.
    Fixed {
        field: Path,
    },
    Delete,
}

/// What a read covered, to watch.
#[derive(Clone, Debug, PartialEq)]
pub enum Range {
    Component {
        node: NodeId,
        entity: EntityId,
        component: Name,
    },
    Entity {
        node: NodeId,
        entity: EntityId,
    },
    Children {
        node: NodeId,
    },
    Query {
        node: NodeId,
        cond: Cond,
    },
    List {
        node: NodeId,
        component: Name,
        list: Value,
    },
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct WatchId(pub u64);

/// A change to what a watch watches: `range` indexes the ranges it was made with.
#[derive(Clone, Debug, PartialEq)]
pub struct Event {
    pub position: Position,
    pub range: usize,
    pub entity: Option<EntityId>,
    pub kind: EventKind,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum EventKind {
    /// What the range reads may differ from what it read before this position.
    Changed,
    /// The entity matches the query from this position on.
    Entered,
    /// The entity stopped matching the query at this position.
    Left,
    /// History was purged here: anything may have changed.
    Reset,
}

/// A blob's or a hold's lifetime is the longest of its leases and the life of the kept values naming it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Kept {
    Blob(Hash),
    Hold(HoldId),
}

/// How a store is set up.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Config {
    /// The bytes the indexes the store builds may hold together, each row counted as [`crate::rules::row_bytes`].
    pub index_space: u64,
}

impl Default for Config {
    fn default() -> Config {
        Config { index_space: u64::MAX }
    }
}

/// An index the store built for queries: of a component's values, or an order of entities (`component` none).
#[derive(Clone, Debug, PartialEq)]
pub struct Built {
    pub component: Option<Name>,
    pub index: Index,
    /// What its rows take, by [`crate::rules::row_bytes`].
    pub bytes: u64,
    pub current: bool,
}

#[derive(Clone, Debug, PartialEq)]
pub enum Error {
    /// Outside the handle's scope, or not there at all; the two are never told apart.
    NotFound,
    /// The handle lacks the right, or asked to widen its scope.
    Denied,
    /// A function failed.
    Failed(Fail),
    /// A field change at a value merged branches disagree on.
    Conflict,
    /// The request is malformed: what it names isn't what it must be.
    Invalid(String),
    /// The storage under the store failed; nothing of the operation was written, and a store may refuse every
    /// write after it until it is opened again.
    Storage(String),
    /// A read needs what the store is still building ([`Store::build`]): an index a query needs, or what a
    /// declaration changed; asked again once it is current, the read answers.
    NotCurrent,
}

impl Error {
    pub fn invalid(m: impl Into<String>) -> Error {
        Error::Invalid(m.into())
    }
}

pub type Result<T> = std::result::Result<T, Error>;

/// A handle on a store. Every handle has a scope, and reads and writes reach only what it covers.
///
/// Reads return values sharing the store's own (values are shared by count), so a read copies nothing.
pub trait Store: Sized {
    fn scope(&self) -> &Scope;
    /// A handle on the same store with a narrower scope.
    fn narrow(&self, n: Narrow) -> Result<Self>;
    /// The position every read through this handle is as of: the last written, or the one [`Store::at`] gave.
    fn position(&self) -> Position;
    /// A handle with this one's scope reading the store as of `position`, which it can't write through. History a
    /// squash, a retention, an expiry or a purge took away reads as taken away; an ordered list reads its rows as
    /// they were placed then.
    fn at(&self, position: Position) -> Result<Self>;

    /// A new node under `parents` (none: a new root, for a handle on every node).
    fn node(&self, parents: &[NodeId]) -> Result<NodeId>;
    /// The node's parents in scope.
    fn parents(&self, node: NodeId) -> Result<Vec<NodeId>>;
    /// The node's children in the order they were made, after `after`.
    fn children(&self, node: NodeId, after: Option<NodeId>, limit: usize) -> Result<Vec<NodeId>>;

    /// A new entity id. It has nothing until a change gives it a component.
    fn entity(&self) -> Result<EntityId>;

    /// Declares a component's retention and schema, in force on every branch from this position.
    ///
    /// A declaration that changes the schema's version, reader or indexes of a component with values starts
    /// making its indexes again, in bounded steps through [`Store::build`]; its ordered list is placed again at
    /// once. Until that is done a query naming the component, past or present, answers [`Error::NotCurrent`]; other
    /// reads answer as usual, a value as it did, its old shapes read through the schema's reader.
    fn declare(&self, component: &str, decl: Decl) -> Result<Position>;

    /// Applies the changes at `node` in order, all or none.
    fn apply(&self, node: NodeId, changes: Vec<Change>) -> Result<Span<Position>>;
    /// Makes the live changes to the component at the node from `from` to `to`, which must write one field (or all
    /// of it), one change at the position of the last, its result fixed. Reverted changes in the run, and their reverts, go. No value anything reads changes:
    /// changes that read a value the run took away keep their results. Fewer than two changes in the run: `None`.
    fn squash(
        &self,
        node: NodeId,
        entity: EntityId,
        component: &str,
        from: Position,
        to: Position,
    ) -> Result<Option<Position>>;
    /// Removes what `what` names from history, leaving no record of it; watches see a reset.
    fn purge(&self, what: Purge) -> Result<Position>;
    /// Removes every expiring value whose time has passed by `now`, and ends leases that have; for a handle on
    /// everything.
    fn expire(&self, now: Time) -> Result<Option<Span<Position>>>;

    fn get(&self, node: NodeId, entity: EntityId, component: &str) -> Result<Got>;
    /// The entity's present components in scope, by name.
    fn components(&self, node: NodeId, entity: EntityId) -> Result<Vec<(Name, Got)>>;
    /// The changes that made the component's value at the node, along its ancestry, newest first, before
    /// `before`.
    fn history(
        &self,
        node: NodeId,
        entity: EntityId,
        component: &str,
        before: Option<Position>,
        limit: usize,
    ) -> Result<Vec<Entry>>;
    /// The entities with a component in scope at the node that `cond` holds for, a page at a time, in `order`: by
    /// each key in turn (where an entity's values have sides, the keys of the side that comes first; nil where
    /// it has none), then by entity id. A page starts after the row the cursor names, so writes between pages move
    /// nothing.
    ///
    /// A query reads only indexes. Where none covers a part of the condition, or serves the order, the store builds
    /// one ([`crate::rules::needs`]) and answers [`Error::NotCurrent`] until it is current; from then on it keeps
    /// it current on every write and at every branch like a declared one. Built indexes are kept within the store's
    /// space ([`Config`]): when they need more, the one whose last use is longest ago, weighed by what keeping it
    /// current has cost since, goes first; those the latest query needs, and declared ones, never go.
    fn query(&self, node: NodeId, cond: &Cond, order: &[Sort], cursor: Option<&Cursor>, limit: usize) -> Result<Page>;
    /// Reads up to `steps` entities into the indexes being built, and makes as many again for the components a
    /// declaration changed ([`Store::declare`]), the oldest of either first; true while any is still building.
    fn build(&self, steps: usize) -> Result<bool>;
    /// The indexes the store has built, and is building.
    fn built(&self) -> Vec<Built>;
    /// Entries of an ordered list at the node from place `from`; an entity whose place merged branches disagree on
    /// is in it at each. Needs the component's [`Index::List`].
    fn list(&self, node: NodeId, component: &str, list: &Value, from: usize, limit: usize) -> Result<Vec<EntityId>>;
    /// The entity's first place in the list.
    fn rank(&self, node: NodeId, component: &str, list: &Value, entity: EntityId) -> Result<Option<usize>>;
    fn count(&self, node: NodeId, component: &str, list: &Value) -> Result<usize>;

    /// A handle that records what is read through it.
    fn tracking(&self) -> Self;
    /// What has been read through this handle since it was made, or since this was last called.
    fn ranges(&self) -> Vec<Range>;
    /// Watches `ranges` from just after `since`.
    fn watch(&self, ranges: Vec<Range>, since: Position) -> Result<WatchId>;
    /// What changed since the last call, in position order.
    fn events(&self, watch: WatchId) -> Result<Vec<Event>>;
    fn unwatch(&self, watch: WatchId) -> Result<()>;

    /// Stores bytes once by hash, kept at least until `until`.
    fn put_blob(&self, bytes: &[u8], until: Time) -> Result<Hash>;
    /// A blob named by the component's value at the node.
    fn blob(&self, node: NodeId, entity: EntityId, component: &str, hash: Hash) -> Result<Option<Arc<[u8]>>>;
    /// A thing outside the store of kind `kind`, described by `data`, kept at least until `until`. Inside a value
    /// it is named `{"$hold": <id>}`. Once nothing keeps it, it goes on its kind's release list.
    fn hold(&self, kind: &str, data: Value, until: Time) -> Result<HoldId>;
    /// Keeps a blob or hold at least until `until`.
    fn keep(&self, what: Kept, until: Time) -> Result<()>;
    /// The holds of a kind nothing keeps any more, for whoever releases that kind.
    fn releases(&self, kind: &str) -> Result<Vec<(HoldId, Value)>>;
    /// Takes a released hold off its kind's list.
    fn released(&self, kind: &str, hold: HoldId) -> Result<()>;
}
