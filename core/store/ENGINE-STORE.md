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

- An order is served by an ordered index on its one key, or a composite index starting with its keys, all in one
  direction, on a component the condition requires. A condition no index covers with an order no index serves is
  refused, since no bounded page can give that order.
- A cursor is the last row read (its keys and entity id), so the next page is a range read after it, unmoved by
  writes between pages.
