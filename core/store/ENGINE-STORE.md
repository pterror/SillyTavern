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

- **The graph is split into first-parent paths.** A node continues its first parent's path when it is the first
  child placed after it there, and starts a path of its own otherwise; it is named on its path by its first-parent
  depth, so a node's first-parent ancestry is the paths it crosses, each up to a depth. Each node keeps one
  skew-binary jump pointer, and each merge its sides (the nodes above some parents but not all) as an interval of
  depths per path, indexed under the aligned power-of-two blocks it covers. The path a node starts is fixed when it is
  made, so the number of paths an ancestry crosses is the number of times it passes a node as a later child; no
  rule fixed at creation bounds that by a logarithm of the graph for every shape it can grow into.
- **A node that decides a value keeps it composed.** A node with its own changes to an entity's component (or
  deletes of the entity), and a merge whose sides changed it, keeps the composed value's trees, a version from each
  position it changed at, keyed by `(entity, component, path, depth, from)`. A read at a node is one reverse seek per
  path its ancestry crosses, stopping at the nearest deciding node; a merge decides what its sides changed, so no
  read goes past one, and there is no history walk and no recursion. A version records the schema reader it was
  shaped by; while a declaration changing the reader is being made again, a value whose version a reader no longer in
  force shaped is composed from its changes.
- **A change above reaches nodes below.** A change at a node recomposes the nodes it reaches, ancestors first: the
  deciding nodes on first-parent chains under it (each path holding some is listed under every path its chain
  crosses, at the depth it crosses at, so they are a range read), and the merges it is beside with what is under
  them. A write costs the cells and rows of its entity on the nodes under it that decide it.
- **A change's result reads the value just before its position**, everywhere above it; a re-run (a revert's, a
  purge's) composes it from the changes, since cells hold the value now.
- **History is read in one lookup a path.** Each live change has an entry by `(entity, component, path, position)`
  naming its depth; a history page reads, newest first, the entries of each path the ancestry crosses (and of each
  merge side on it), and each change's record part.

## Queries

- **A query reads only indexes.** A node deciding an entity's value holds a row for each key where its keys differ
  from its first parent's: positive where it gains the key, negative where it loses it, keyed by
  `(index, path, key, entity, depth)`. A query at a node reads the rows of the paths its first-parent ancestry
  crosses, each cut at the depth it crosses at; the nearest row of an entity and key decides, from the rows alone, so
  a query's cost doesn't grow with the branches that changed other entities. A condition is streams of entities in id
  order: a key's entities, unions, intersections that drive on the part with the fewest rows (a count of each key's
  positive rows, an engine fold, plans them; `words` drives on its rarest word), `not` as what the scope reaches
  minus what it negates, and conditions that range over keys (comparisons, a composite's prefix) as a check of one
  entity's keys, which ordered, composite and order indexes keep by entity too. Every part of a condition (module
  operators included, as an index of the operator's answer for its argument) and every order is served by an index,
  declared or built. What none serves, the first query that needs it starts building (`rules::needs`), answering
  `NotCurrent` until it is current; `Store::build` steps over the entities with the component (every entity, for an
  order index), oldest index first. The engine runs those steps as background work under a budget, in its write
  path: a build is a run of commits of derived entries, each step's rows written in one group commit, and the write
  path keeps rows current from the first step on (rows for entities not read yet are written too; a later step
  rewriting them is idempotent).
- **Rows by position.** Rows of presence and of declared indexes are kept once closed, by the position they held
  from, with the position they held until; a query as of a past position reads the rows that held then, the closed
  ones of each entity and depth it passes over among them.
- **Built indexes are a cache with a space bound.** Their rows count against the store's `Config::index_space`;
  past it, the one longest unused, weighed by the rows writes changed in it since that use, is dropped (its
  entries removed by the cleaner like any dead run), never one the latest query needs nor a declared one. The engine
  keeps, per built index, its last use and its write count since, durably, so a restart neither rebuilds nor
  forgets what to drop next. The bound is bytes, each entity's keys at a node where its own changes or a merge make a
  value no parent has counted as `rules::row_bytes`, the same in every store, whatever rows hold them.
- **An order index covers every entity**, keyed by its keys in that order (the direction is part of the key's
  comparison, so one scan gives the order, ties by entity id). An order is served by an ordered index on its one key,
  or a composite index starting with its keys, all in one direction, on a component the condition requires;
  otherwise by an order index for exactly that order. An order is walked a key at a time, the entities of a key in id
  order; on fewer keys than a composite index holds, the entities of one value of those keys are put in id order
  together.
- A cursor is the last row read (its keys and entity id), so the next page is a range read after it, unmoved by
  writes between pages.
- **A declaration that changes a component's indexes is built like a missing index.** Its commit records the
  declaration and that the component is being made again (`REBUILD`); `Store::build` then steps over the entities
  with the component, making each one's cells' and rows' history from the declaration on. Until the last step a
  query naming the component, past or present, answers `NotCurrent`; a value reads as before. Writes keep the rows
  current meanwhile. Its ordered list is placed again in the declaring commit, since a list's placement history is
  kept by the position each placement was made at.
- Reads as of a past position read no built index (its rows are current only); where the indexes declared then
  don't serve a query, it is answered by checking each entity's values.
