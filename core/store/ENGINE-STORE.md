# What the store on the engine must keep

The store on the engine (build order 7) passes `store_suite!` like the model. These are the parts of the
interface that decide what it stores, beyond the current values.

## Reads as of a position

`Store::at(p)` reads the store as of any position it has reached, and a watch from a past position catches up by
comparing what each log entry since then changed, as of the positions before and after it. So the engine store
keeps, durably:

- **Each change's results over time.** A revert re-runs later changes and their new results hold from the
  revert's position; the earlier results still answer reads before it. A result is stored with the schema version
  it was computed under, and read through the reader in force at the position read.
- **When each change and revert was live.** A revert of a revert brings back what it undid; liveness changes only
  at revert positions, so it is a short list per entry.
- **Declarations by position**, and each node's position, so a node made later is not there.
- **Index rows by position.** A query as of `p` must give the same rows, the same page fill and the same bounded
  reads as a query then. Either rows carry the positions they hold between (base and branch rows alike), or reads
  as of the past scan; the model scans, which a 10b-row store can't.
- **Each ordered list's placement history.** A list's order is not a function of values: a row keeps the place it
  was put at. Reading a list as of `p` needs the rows as they were then (the model replays an insert/remove log;
  the engine needs a persistent, versioned counted structure, or that log with checkpoints).

History a squash, a retention, an expiry or a purge took away reads as taken away; nothing else is ever rewritten.
A purge also forgets the placement history of rows nothing of the entity is left at (they stay as rows of no
entity, so the other rows keep their places).

## Values are content trees

A change's results and argument are kept as root nodes of `st_core_value::tree`: each node below a root is kept
once, by its content id, counted by the roots and nodes naming it, and goes with the last of them. A version
therefore costs the nodes it changed (an append to a long list, its chunk and the path above it), and a record
holds only the nodes the keyspace before it lacks.

## Values compose per field

A change owns only its field: the value at a node is its parent's with the node's own changes written over it.
Consequences:

- **A change above reaches rows below.** A field written at a node changes the value at every node under it that
  wrote other fields of that component, so the index and list rows at those nodes change too. A write costs the
  rows of its entity's component on the nodes under it that hold any; the model finds them by ancestry.
- **Merges hold rows.** At a merge whose value no parent has (sides changed different fields, or disagree), the
  value is made at the merge, and so are its rows. Making a merge node computes them for the entities its
  parents' sides changed.
- **A merge compares what each side changed since the shared history**, part by part: the paths of the changes on
  nodes above one parent but not all of them.

## Queries

- **A query reads only indexes.** Every part of a condition (module operators included, as an index of the
  operator's answer for its argument; `not` through what it negates) and every order is served by an index, declared
  or built. What none serves, the first query that needs it starts building (`rules::needs`), answering
  `NotCurrent` until it is current; `Store::build` reads entities into it in bounded steps, oldest index first.
  The engine runs those steps as background work under a budget, in its write path: a build is a run of commits of
  derived entries, each step's rows written in one group commit, and the write path keeps rows current from the
  first step on (rows for entities not read yet are written too; a later step rewriting them is idempotent).
- **Built indexes are a cache with a space bound.** Their rows count against the store's `Config::index_space`;
  past it, the one longest unused, weighed by the rows writes changed in it since that use, is dropped (its
  entries removed by the cleaner like any dead run), never one the latest query needs nor a declared one. The engine
  keeps, per built index, its last use and its write count since, durably, so a restart neither rebuilds nor
  forgets what to drop next. The bound is bytes, each row counted as `rules::row_bytes` (its key in the order-preserving encoding and its ids), the same in every store.
- **An order index covers every entity**, a row at each node holding rows for any of its components, keyed by its
  keys in that order (the direction is part of the key's comparison, so one scan gives the order, ties by entity
  id). It is updated when any of the entity's components changes at a node above one of its rows.
- An order is served by an ordered index on its one key, or a composite index starting with its keys, all in one
  direction, on a component the condition requires; otherwise by an order index for exactly that order.
- A cursor is the last row read (its keys and entity id), so the next page is a range read after it, unmoved by
  writes between pages.
- **A declaration that changes a component's indexes is built like a missing index.** Its commit records the
  declaration and that the component is being made again (`REBUILD`); `Store::build` then steps over the entities,
  oldest first with the indexes being built, making each one's rows' history from the declaration on. Until the last
  step a query naming the component, past or present, answers `NotCurrent`; a value reads as before. Writes keep
  the rows current meanwhile. Its ordered list is placed again in the declaring commit, since a list's placement
  history is kept by the position each placement was made at.
- Reads as of a past position read no built index (they would need index rows by position); the model scans for
  them, and the engine needs index rows with the positions they hold between to answer them at scale.
