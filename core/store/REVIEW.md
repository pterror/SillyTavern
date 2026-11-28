# Engine and store: architecture review at e350c5c51

Paths are relative to `review-src/core/`. "Req" names the requirement a finding fails: PLAN.md's Engine and Store
sections, ENGINE-STORE.md (the store's own contract), and the owner's additions (O1 every operation as fast as
possible, O2 right by construction rather than tuned, O3 a boundary that costs nothing, O4 memory bounded by
constants, O5 no cost that grows with history or size beyond what the result needs, O6 writes all or none).

Where a fix needs an architectural decision (data model, module boundaries), the "Design" line offers options.
Choosing between them is the owner's call.

---

## 1. A value read walks the entity's whole history across nodes

**What.** `Tx::value_in` (store/src/durable/cells.rs:649-689) first loops over every node where the entity has a
change to the component (`cx.cands`, built from `Sum` at 588-603) and runs `is_ancestor` on each. Then, at a node
that "decides", `compose` (691-736) **always** computes the parent's value first (`value_in(cx, ps[0])`, line 695)
and only then writes its own changes over it, even when they include a whole-value write. So if an entity is changed
at every node of a chain of depth d, a read at the tip recurses d frames down to the root, and each frame scans that
node's changes (`own_tail`, 552-586). The recursion is in Rust, so a deep enough chain overflows the stack. Finding
the nearest deciding ancestor (665-681) loops over every candidate again. The `Sum` that lists those nodes
(278-323) is one value per entity, holding every component and every node. It is decoded, cloned and rewritten
whole on every new cell (`insert_rec`, 884-922) and every removal (995-1015).

**Why wrong.** O5 and O1: a `get`, plus every query candidate check, index derivation, watch probe and re-run that
composes values, costs O(nodes the entity was ever changed at) plus O(depth) recursion, not what the result needs.
The `own_tail` comment (549-551) says a long history costs what its last whole write left. That holds within one node
only.

**Design.** Keep, at each node that decides the value (its own change, or a merge), the composed value's root id.
This is cheap because values are content trees. Key these cells so that finding the nearest deciding ancestor is a
seek, not a scan. For example, key a cell by `(entity, component, path id, depth)` under a decomposition of the graph
into first-parent paths. A read is then one reverse seek per path change on the way to the root, and a heavy-path
style decomposition keeps the number of path changes logarithmic. A merge stays a deciding node, as it is now. Stop
`compose` at a whole write. `Sum` goes away, or becomes per-(entity, component) keys.

**Size.** Large: the history layout of `cells.rs`, `rows.rs` (which uses the same cell sets) and the derivation that
writes it.

## 2. Queries scan every branch and every past version, and check every candidate against its values

**What.**
- Rows are `ROW | id | key | entity | node` (store/src/durable/keys.rs:170-172). A query at node n reads the rows of
  **every** node for the key and drops those whose node is not an ancestor (query.rs:181-201, 273-304, 594-613). The
  cost is the key's rows across all branches.
- A past query (`Store::at`) also reads every closed row the key ever had (`HIST`, query.rs:305-329, 351-354) and
  keeps those whose `[from, to)` covers the position. The cost grows with the key's whole history.
- `rows_in` (Cmp, composite Eq) collects every matching row into a `BTreeSet` before returning a page
  (query.rs:273-331, 377, 438). That is unbounded memory, and its cost is the whole range, not the page.
- An order that no current index serves, and **every** ordered query at a past position (`served` is forced to `None`
  when `past`, query.rs:512-516), gathers every match and sorts it (543-557).
- `Cond::Not` is never served (`return Ok(None)`, query.rs:483), and nor is anything else `cands` can't serve.
  Those queries fall back to `all_src`, a scan of every entity in the store (487-492, 530-533).
- `words` drives on the alphabetically first word of the query (`rules::words` returns a `BTreeSet`; query.rs:450).
  That word is not the rarest one.
- Every candidate is then checked by `member` (cells.rs:833-837). It composes values (`present` reads components
  until one is present, 788-798), evaluates the scope condition, and re-evaluates the whole condition. That includes
  calling module operators through `tx.call` (cells.rs:1372-1374). `walk` also recomputes each candidate's sort keys
  from values (query.rs:572-575, 605, 660).

**Why wrong.** ENGINE-STORE.md:52 says "A query reads only indexes", and so does `Store::query` (interface.rs:597).
The code reads indexes for candidates and then values for every candidate. The PLAN's "filtered by ancestry" is
implemented as a scan of every branch's rows, and ENGINE-STORE.md:18-20 requires past queries with "the same bounded
reads as a query then". Both fail O5. Gather-and-sort and `rows_in` also fail O4.

**Design.** Use the same path-keyed layout as in finding 1 for rows: `ROW | id | key | path | depth | entity`. A query
at n then reads only the rows on n's ancestor paths, cut at n's depth on each. Shadowing (a nearer node overriding a
farther one) needs one decision per entity, made from the rows themselves: the nearest row for each entity wins. No
value read is needed. For past reads, use a multiversion layout whose reads cost O(log n + result) for a position: a
multiversion B-tree's time-splitting, or versioned row keys where a closed row is kept under the key range of its
interval. Add a per-key selectivity count (the engine's fold operands could keep it) so a conjunction drives on the
smallest index, and `words` on the rarest word. The decision for the owner is whether "reads only indexes" is the
contract. If it is, `member` must go and the row layout must carry everything `member` checks now.

**Size.** Large: rows, query planner, past-read layout.

## 3. History rewrites run as one unbounded transaction

**What.** Each of the following runs to completion inside one `op`, holding in memory what it collects:

| Operation | Where | What it holds and does |
|---|---|---|
| Retention change to Current or Expiring | ops.rs:394-411 | Collects every (entity, node) cell of the component (`all(compes(c))`), a plan per cell with its whole value, and applies them all. Then `reindex` and `relist` (`cells_of(c)`, rows.rs:501-514) do the same over every cell. |
| Purge of an entity | mod.rs:600-610, ops.rs:534-549 | Reads every position of the entity (`all(eposes(e))`) into a `BTreeSet` that becomes part of the `Op`. Then `replay_entity` (cells.rs:1294-1349) clears and **re-runs every change function in the entity's whole history**, not just those after the purged change. |
| Purge of a node | ops.rs:550-569 | Collects every descendant (`under`, graph.rs:254-267), every cell at them and every write of each. It then replays every touched entity whole. |
| Expiry | ops.rs:642-685, kept.rs:234-247 | Scans every due entry with `usize::MAX`, and every passed blob and hold lease, into memory, all in one record. |
| Squash | ops.rs:459-463 | Reads every write at the node, not just the run, then rederives rows from the run's start over every history node (rows.rs:352-450). |
| Revert | cells.rs:1256-1291 | Collects every later write at every descendant node into one `todo` vector. |
| Merge node | ops.rs:340-355 | Derives every entity changed on any side node in one commit. `sides_of` (graph.rs:220-243) and the merge entry (215) list every side node. |

**Why wrong.** The task asks whether retention changes, purge, squash and expiry can run in bounded steps. They
can't: nothing in the layout lets them stop and resume. Each one's cost and memory are O(component), O(entity
history) or O(subtree). That fails O4, O5 and the PLAN's "bounded steps" pattern, which `build` follows
(built.rs:92-149). All or none (O6) is kept, but only by making the transaction unbounded.

**Design.** Make each rewrite two phases:
1. A durable rewrite entry, like `REBUILD` (ops.rs:375-384), that makes the rewrite take effect logically at its
   position. Reads apply it as a mask: from that position, the component keeps only its latest change, or the purged
   positions read as absent.
2. Physical work in `build`-style bounded steps, cursored by entity or cell.

Retention can then be a read rule plus background compaction rather than a rewrite at declaration. Purge needs the
re-runs it requires ("re-runs every later change that read what it took away", interface.rs:17-18) bounded by the
changes after the purged one, not the entity's whole history. That works only if results carry which value they read.

**Size.** Large: every rewrite operation, and a read-side mask.

## 4. Purge doesn't remove the bytes; Current, Expiring and squashed history stay in the log forever

**What.**
- Records are released only by purge (ops.rs:629-636) and by blob collection (kept.rs:283-285). No other site calls
  `release_record`.
- A write to a Current or Expiring component, a squash, or an expiry removes the change from the keyspace
  (`remove_recs`, cells.rs:944-1018). The record holding its argument, the function results and the value nodes it
  added stays in the log.
- A released record's file is cleaned only once half of the file is released (engine/src/engine/mod.rs:848). Until
  then the purged bytes stay on disk.
- In runs, a deleted key's old value survives until a merge reaches the bottom run. That happens only when dead bytes
  reach the space factor (engine/src/keyspace/mod.rs:56-65, 797-808). Nothing forces it for a purge.
- Purge of an entity releases every record ever tagged with that entity (`RECENT`), records holding other entities'
  changes included.
- A blob is kept twice: its bytes in the keyspace (`BLOB`, kept.rs:103-109) and in the record that put it. Extending
  a lease re-puts the whole blob (kept.rs:116-121).

**Why wrong.** The PLAN says "Purge … removes the bytes from the log and every run and leaves no record". Retention
"current value only" doesn't hold on disk, where every version stays, and that fails O5 in space. Expiry leaves
expired values readable from the log files.

**Design.** Two options; the choice is the owner's:
- (a) Make the log a write-ahead log, truncated once runs cover it (see finding 5). Then only runs hold data, and a
  purge needs a targeted rewrite of the runs that may hold the purged keys: a purge tombstone over a key range that
  forces those runs' merge in bounded steps.
- (b) Crypto-shredding: a data key per purge unit, dropped on purge, so the bytes become unreadable everywhere,
  backups included, in O(1). This conflicts with sharing content nodes by id across entities, so it needs a decision.

Either way, blob bytes belong in one place only, with the lease kept apart from the bytes.

**Size.** Large: engine and store.

## 5. The engine keeps a permanent record log the store never reads; history is stored twice, in two position spaces

**What.** The store reads records only to replay them (`derive`, ops.rs:1397-1474). Its `Log` trait
(disk.rs:40-55) has no read by position, and the store never calls `Engine::read` or `Engine::after`. The store keeps
its full history in the keyspace:
- `LOG` per position, `EPOS` per entity and position, `CELL` with each change's argument and results
  (keys.rs:128-160);
- its own position counter (`Meta::last`, state.rs:11, tx.rs:316-319), separate from the engine's record positions,
  which it uses only for tag keys (tx.rs:321-326).

The engine still runs a whole layer of machinery to keep records at permanent positions:
- the native index, moved index, released marks, per-file accounts, the clean queue, relocation and gone marks
  (engine/src/engine/mod.rs:787-892, 1197-1312; clean.rs);
- `read(pos)` and `after(pos)` (mod.rs:1593-1742).

**Why wrong.** Every byte of history is written to the log and again into runs, and cleaning moves it a third time.
That fails O1, O5 and the space bound. Two position spaces are a duplicated responsibility. The PLAN asks the engine to
give records "a permanent position" and to "clean the log", so this is a conflict between the plan and the owner's
cost rules.

**Design.** The owner chooses one of:
- (a) The store's position is the engine's record position, one per change. The log is the history and the store's
  `LOG`, `EPOS` and per-change argument copies go.
- (b) The log is a write-ahead log only, dropped once runs cover it. Then positions, release, cleaning and relocation
  leave the engine.

**Size.** Large; it changes the engine's contract.

## 6. The store is single-threaded, and every write holds every read for an fsync

**What.** `DurableStore` is built on `Rc` and `RefCell` (store/src/durable/mod.rs:26-82). `Shared::op` waits for
durability on the calling thread (`self.log.commit(stage)`, mod.rs:192, which is `commit_staged_wait` in
tests/common/mod.rs:340-345). A stage is refused if anything was derived since it was made
(engine/src/engine/mod.rs:1171-1175). So no second write can be staged while one is in flight, and the engine's group
commit never groups two store writes. Every query also runs through the write path: `Op::Prepare` makes a stage (a
pin and a keyspace read in `Engine::stage`, engine/src/engine/mod.rs:595-610), writes a record header into it, and
clones every watch (mod.rs:122-170, 926-936).

**Why wrong.** O1. One core serves all users' reads, writes and change functions. A write's fsync stalls every read,
and write throughput is one fsync per operation. The engine's concurrent snapshots go unused.

**Design.**
- Reads on engine snapshots from any thread: the store's shared state becomes `Arc` with immutable snapshots of
  `Meta` and `Registry` per position.
- Writes stacked: stage N+1 derives over stage N's unpublished entries. The engine already reads a group's earlier
  entries (`Below`, mod.rs:388-393), so a group can take several stages and sync once.
- `Prepare` takes no stage unless it starts or drops an index.

**Size.** Medium-large.

## 7. A write costs O(all watched ranges); pending events grow without bound

**What.**
- Every op clones every live watch, its pending events included (mod.rs:140).
- For each change, `probe` loops over every range of every watch, checks ancestry, and reads the full state before
  (watch.rs:289-358). `report` reads it again after (361-439).
- A declaration with a query watch reads every entity holding the component (`all(compes(c))`, watch.rs:320-328), and
  `catch_up` does the same (161-169).
- Pending events are an in-memory `Vec` that grows until the caller drains it (watch.rs:19, mod.rs:212-216).
- `catch_up` scans the whole `LOG` since the watch's position, whatever the ranges cover (watch.rs:77-95).

**Why wrong.** O1 and O5: write cost grows with sessions times views, not with the write. O4 for pending events. The
PLAN's wire design makes every view a watch, so this cost is on the main path.

**Design.**
- Index watched ranges by what a write touches: (entity, component) for component and entity ranges; for query
  ranges, the index ids and keys their condition reads. A write then consults only the ranges keyed by its touches.
- Events are a position cursor over a durable change feed rather than a memory queue.
- `catch_up` for an entity range reads that entity's positions (`EPOS`), not the whole log.

**Size.** Medium.

## 8. List reads are linear off the base node or under a scope, and their marks only accumulate

**What.**
- A list read through a scope with an entity condition, or at a node not under the list's base, walks the **whole
  list** and computes `visible` for each entity (lists.rs:928-948).
- Under the base, `checked` scans every node that ever had a mark in the list and runs `is_ancestor` on each
  (875-908). Every marked entity becomes a "special" (950-972).
- Pages, ranks and counts loop over the specials (1007-1021, 1079-1080, 1094-1095).
- Marks (`LBRANCH`, `LBNODE`) are written (816-827, 830-872) and never deleted: no site deletes them, not even purge
  of a node. So every rewrite (`check_from`) and every branch change adds a cost that every later read pays.
- Past reads scan every anonymous (purged) element (973-980).
- `visible` loads every element the entity ever had in the list (642-658).

Commit 7b044c723 says "a page is a walk to its start and its entries, a count one read, whatever the list holds away
from the base". The code doesn't do that.

**Why wrong.** O5. ENGINE-STORE.md:21-23 asks for "a persistent, versioned counted structure". The versioned links
are that (sound, see below), but branches and scopes are handled by scanning.

**Design.** A persistent counted tree per branch: a node's list is a version sharing structure with its parent's, made
copy-on-write when the node first changes it. Reads at any node and position are then O(log n) walks with no marks. A
scoped list read needs a counted structure restricted to the scope's condition, or the scope must be decided to
filter pages, not ranks. The scope semantics for lists are the owner's call.

**Size.** Large.

## 9. Long values: each write re-encodes and re-hashes the whole value, and each read materializes it

**What.**
- `tree::encode` walks the whole value and hashes every chunk on each write (value/src/tree.rs:106-159, 209-256,
  called from content.rs:143-149). The memo helps only for subtrees whose pointer it has seen. An append to a long
  list re-hashes every chunk's bytes.
- `fact_key` encodes every argument of every function call again to key the result (ops.rs:719-727, 738-743).
- `load` decodes the whole tree (content.rs:151-158). Index keys, conditions and composition all read whole values
  (cells.rs:730, rows.rs:187-195).
- A refcount bump rewrites the node's whole encoding beside its count (content.rs:81-87, 247-256), because the store's
  `Staging` offers only put and del (disk.rs:22-37) while the engine has `Add` operands
  (engine/src/engine/view.rs:285-288).

**Why wrong.** O5: a write costs O(value size) in CPU, though storage costs O(log). O3: the boundary forces
read-modify-write.

**Design.**
- The `Value` the kernel and the store share is itself the persistent chunked tree. Each node keeps its id once it is
  computed, children are loaded lazily, and an edit path-copies.
- Refcounts live under their own key and are updated with the engine's `Add` operand. `Staging` exposes the engine's
  fold operands.

**Size.** Medium for the refcount and `Staging`; large for `Value`, which spans the kernel.

## 10. Built indexes step over every entity in the store; operator conditions build an index per argument

**What.**
- `build` and `rebuild` step through the `ENT` table, every entity in the store (built.rs:109-110, 128-129). Each
  entity counts as a step even without the component. `COMPE(c)`, the entities with the component, exists
  (keys.rs:149-154) and is unused there.
- A module operator condition is served by an `Ordered(Key::Op { func, arg })` index (query.rs:473-482,
  rules/mod.rs:378-384), so every new argument value starts a full build. That costs O(store) function calls per
  distinct argument.

**Why wrong.** O5. The PLAN's "reading the rows once" means the component's rows, not the store's entities.

**Design.**
- Step over `COMPE(c)`. This is a small change.
- Operator conditions need a decision: either they are residual filters over a candidate set some other index serves,
  or a module declares the key function the operator ranges over, indexed once.

**Size.** Small for the first; the second needs an owner decision.

## 11. Memory is not bounded by constants

**What.**
- The store's caches are bounded by **entry count**, not bytes, and hold `Value`s of any size. When one fills, all of
  it is cleared (`NODE_CACHE` 65536, `GRAPH_CACHE`, `DECL_CACHE`, `MEMO`; tx.rs:53-83, 465-468, 642-644). The module
  doc (durable/mod.rs:1-3) claims they are bounded by constants.
- The registry is held whole in memory (state.rs:142-176). It is scanned linearly by `find` and `of` on every write
  and lookup (state.rs:184-202). It is cloned on every write that sets a row: `self.registry()` is `Rc::make_mut` on a
  shared `Rc` (rows.rs:143, tx.rs:304-306).
- `forget_cell` loops over every index in the registry (durable/mod.rs:1012), and `derive_cell` over every order
  index (rows.rs:180-183).
- Each run keeps its prefix filter's block index resident (engine/src/keyspace/run.rs:377, 458-471). It grows with
  the run's distinct prefixes: about one boxed key per 4096 prefixes.
- Engine memory outside the pool budget:
  - a thread-local pool of up to 32 spare cursor segments of 16 KB each (engine/src/keyspace/block.rs:256-275);
  - memtable bytes counted by an estimated `ENTRY_OVERHEAD` of 104 (engine/src/keyspace/mem.rs:10-11).
- `Tx::all` reads whole prefixes into memory (tx.rs:235-238). It is used for every position of an entity
  (mod.rs:601, cells.rs:1298, ops.rs:541), every child of a node (graph.rs:112-117), every entity with a component
  (ops.rs:396, rows.rs:503, watch.rs:323) and every list element of an entity (lists.rs:864, 1108, ops.rs:534).
- Blobs are read whole (mod.rs:863). `releases` returns every released hold of a kind.

**Why wrong.** O4.

**Design.**
- Byte-weighted LRU caches, or none: see finding 17.
- A registry indexed by component and kept per snapshot.
- Prefix-filter indexes paged through the block cache like any index block.
- Streaming visits in place of `all`.
- Blobs read by range.

**Size.** Medium in total; each is local.

## 12. Graph operations that are linear in the graph

**What.**
- `children(after, limit)` reads every child, then filters and limits (durable/mod.rs:454-476, graph.rs:112-117).
  Paging through n children costs O(n²).
- `is_ancestor` allocates a `HashSet` per call and recurses through every merge's other parents (graph.rs:133-166).
  It runs per candidate row in queries and per range per change in watches.
- `sides_of` runs `is_ancestor` for every side node against every parent (graph.rs:220-243).
- A merge's entry lists every side node (215). `merges_beside` reads every merge a node sits beside on each new cell
  (cells.rs:907, 916).
- Jump pointers store the whole binary-lifting table per node, O(log d) entries (graph.rs:182-190).

**Why wrong.** O1 and O5.

**Design.**
- `children` becomes a range scan from `kid(n, after)` with a limit. This is trivial.
- Merges keep their sides as path intervals under the decomposition of finding 1, not node lists.
- Skew-binary jump pointers (one per node) give the same O(log d).

**Size.** Small to medium.

## 13. Merge policy and the space bound are tuned and measured, not built in

**What.**
- The space bound is met by measuring. Every flush looks up every key it writes in every older run to count what it
  hides (`shadows`, engine/src/keyspace/mod.rs:715-779). When dead bytes reach `SPACE_FACTOR` (2; lines 56-65,
  797-808), the merge takes the whole oldest stretch of runs.
- The tiers use:
  - a learned `flush_unit`, starting at `buffer_bytes / 6` (396, 732-734);
  - a `+0.5` rounding (784);
  - a fallback once there are more than `fan_in * 16` runs (827);
  - a headroom of size/8 + 1 GiB (841);
  - a disk-list refresh through `sysinfo` on every pick (68-77, 805).
- Commit f3b981905 had to keep these lookups out of the cache because they filled it.
- A writer's spilled runs follow a second tier rule, `merge_spilled` (engine/src/engine/mod.rs:233-249).

**Why wrong.** O2: the bound is reached by accounting and thresholds. O1: flush cost is O(keys × runs) in lookups.
Tiering also leaves O(fan_in × tiers) runs for every range read to merge.

**Design.** Leveled merging bounds space by construction: with fan-out f, space amplification is at most about
1 + 1/(f−1). It needs no per-key accounting, and it keeps one run per level for reads. Free space is checked once per
merge, not per pick.

**Size.** Medium, engine-local.

## 14. Write amplification in the row layout

**What.** Each row change writes, or rewrites:
- `ROW`;
- `BACK`, which holds the cell's whole key list, re-encoded each time;
- `HIST` and `RHIST`: the same closed row twice, once by key and once by cell;
- `XCELL` and `EXNODE`, re-put on every `set_rows` even when they already exist.

(rows.rs:108-152, 433-443, 488-496.) Presence and every declared index carry history, so one value change writes
about 6 keys per index.

**Why wrong.** O1.

**Design.** Falls out of finding 2's layout: one versioned row key per (index, key, path, entity), with the cell's
keys derivable from it. `XCELL` and `EXNODE` written once per cell lifetime.

**Size.** Medium, inside the row layout rework.

## 15. Large records are written twice

**What.** A stage's record spills to a `pend-*.rec` file past 1 MiB (engine/src/engine/record.rs:10-11, 83-166).
Commit then reads it back and writes it into the log (engine/src/engine/mod.rs:1179-1186).

**Why wrong.** O1. It exists because the stage runs before the writer owns the log tail.

**Design.** Write the stage into the log as it is made: reserve a log extent per stage, or a file per stage that
becomes a log file. Or write the record only at commit (pieces are already bounded). Either way the record is written
once.

**Size.** Small-medium.

## 16. Engine and store duplicate each other

| Engine has | Store does instead |
|---|---|
| A BM25 text index with block maxima (engine/src/text.rs, `Val::Ranked`, `RankedScan`) | Its own `words` rows (rules/mod.rs:437, query.rs:446-454). The engine's is unused. |
| Counted run indexes and estimates (`Run::rank`, `estimate`, run.rs:564-620) | Its own counted skip list (lists.rs). The engine's are unused. |
| Fold operands (`Add`, `Max`, `Map`, `Counts`) | Read-modify-write: list lengths (lists.rs:394-404), refcounts (content.rs:247-256), `Sum`. `Staging` doesn't expose the folds. |
| Record positions and a log | Its own positions and history (finding 5). |
| A block cache | Its own decoded caches for values, graph nodes and declarations, with separate count-based bounds (finding 11). |

The store also has a per-table prefix rule (`keys::prefix`, store/src/durable/keys.rs:362-379) that encodes which
tables the engine's prefix filters should help. Commits 5545557ea and a9e79a319 grew it from measurement.

**Why wrong.** O2 and O3: each duplicate is a responsibility held twice. The prefix list is a tuning table coupling
the store's key layout to the engine's filter.

**Design.** Decide which side owns text search, counting and positions, and expose the owner's mechanism through
`Staging` and `Keys`. A layout that clusters each entity's keys under the entity's id would need one prefix rule, not
a per-table list.

**Size.** Medium, mostly decisions.

## 17. Boundary costs

**What.**
- Every key crossing into the engine is copied into a buffer with the `USER` tag prepended, and stripped again on the
  way out (engine/src/engine/view.rs:23-46, keys.rs:42-47). Keys of 128 bytes or more allocate.
- Replay reads the whole registry from the keyspace for every replayed record (ops.rs:1410).
- `Stage::view` and `Inner::view` collect layer vectors per call (engine/src/engine/mod.rs:273-280, 746-754).

**Why wrong.** O3, though each cost is small.

**Design.** Give the user keyspace its own key range without a copied tag: a separate tree, or the tag on the engine's
own keys only. Registry deltas are already in the record header (ops.rs:1413-1424); apply them to a registry carried
across replayed records.

**Size.** Small.

## 18. Constants: which follow from requirements and which were tuned

These follow from a requirement or a format and are fine:

| Constant | Where | Why it's sound |
|---|---|---|
| `PIECE_BYTES` 256 KiB | engine/src/log/mod.rs:30 | Gives bounded-memory replay. |
| `WRITE_CHUNK` and `HELD` 1 MiB | engine/src/engine/mod.rs:155, record.rs:11 | Bound a group's memory. |
| `MERGE_STEP_BYTES` | engine/src/keyspace/mod.rs:56 | Gives bounded steps. |
| `SWEEP` | built.rs:19 | Gives bounded steps. |
| `FILE_SHIFT` | engine/src/log/mod.rs:17 | Location format. |
| `LEVELS` 32 | lists.rs:24 | A height cap. |
| Block size and file target | — | Configuration. |

These are tuning, chosen until a measurement came back (O2):

| Constant | Where | Why it's tuning |
|---|---|---|
| `FIRST_ROWS` 32 and `MOST_ROWS` 256 (doubling) | query.rs:113-116 | From e350c5c51's instruction counts. |
| Scan batches of 64 and 256 | query.rs:291, 595, 673, 706; watch.rs:83 | Picked batch sizes. |
| `own_tail` `STEP` 16 | cells.rs:553 | A picked step. |
| `MEMO`, `NODE_CACHE`, `GRAPH_CACHE`, `DECL_CACHE`, cleared whole | tx.rs:65-83 | Picked sizes with clear-all eviction. |
| `KEY_ROOM` 48 | keys.rs:62-63 | A picked allocation size. |
| `IdHasher` | tx.rs:16-51 | Its doc says no outside input chooses its keys, but `ValueAt` and `decls` hold module-chosen component names (tx.rs:58, 86). |
| `RESERVE` 1024 ids | durable/mod.rs:53 | A picked batch. |
| `READERS` 8 | engine/src/engine/mod.rs:380 | A picked handle-cache size. |
| Spill budget `buffer / 4` | engine/src/engine/mod.rs:229-231 | A picked ratio. |
| Merge-policy constants | finding 13 | Thresholds. |
| Bloom 10/7 and prefix 8/6 bits/probes, `PREFIXES_PER_BLOCK` 4096 | engine/src/keyspace/filter.rs:4-10 | 5545557ea, from resident-memory measurements. |
| `SPARE_SEGMENTS` 32 and `SPARE_KEY_BYTES` 16 KiB | block.rs:256-275 | fc3519d82, from reallocation counts. |
| `ENTRY_OVERHEAD` 104 and `OLDER_OVERHEAD` 40 | mem.rs:10-11 | Estimates of allocator overhead. |
| `CHUNK` 128 | val.rs:24 | Map packing. |
| `CHUNK_BYTES` 1024, `MIN_CHUNK_BYTES` /4, `CUT` 7, `LEAF_BYTES` 64 (the last a special case for blob hashes) | value/src/tree.rs:20-28 | 056c00169 changed the chunking after reads fetched too many nodes. |

The 1024-byte hard cut also weakens content-defined resync, because forced cuts shift after an insert. A ratio tied to
`ID_LEN` and a hash rule without a hard cap below some multiple would follow from the chunking's purpose.

---

## What is sound

- **Engine log integrity.**
  - Groups with trailers whose crc is seeded with the file's nonce and the group's start.
  - Per-record sealing, so every read is checked.
  - Torn-tail recovery (engine/src/engine/mod.rs:706-735).
  - Encryption at rest with key change by resealing only the data key.
  - The directory lock.
  - Scrub in steps.
  - Atomic install lists for spilled runs (engine/src/keyspace/mod.rs:1066-1163).
  - Fault injection that covers all of it.
- **A commit of any size in bounded memory.** The stage spills to runs and the record to pieces, and replay streams a
  record back through the same `derive` code (ops.rs:1397-1474).
- **One derivation.** A record holds the operation and what its module functions gave (`Recording` and `Facts`,
  ops.rs:729-760), so replay runs no module and derives exactly what the commit did. Commit and replay share one code
  path.
- **Content trees with refcounts** for values (content.rs). Structural sharing by content id is the right foundation
  for both versions and the wire's "sent once". The costs in finding 9 come from how `Value` crosses into it, not from
  the trees.
- **The versioned link history of lists** (`LNEXT` with `LLINK`, lists.rs:303-404). Each link is one point read now
  and one seek as of a past position, so walks as of any position are O(log n). This answers ENGINE-STORE.md's
  placement-history requirement.
- **Jump pointers on first-parent chains** for ancestry (graph.rs:119-131), as the PLAN asks.
- **The built-index lifecycle.** A durable registry, bounded build steps, a bounded sweep of dropped indexes, and
  `NotCurrent` while building (built.rs).
- **Watch probes read before and after each step,** so rewrites of history are seen correctly (watch.rs:288-439).
- **Scope checks** answer `NotFound` the same way for out of scope and missing (durable/mod.rs:278-336).
- **All-or-none writes.** In-memory state changes only after the engine commit returns (durable/mod.rs:189-221),
  and a failed write drops its stage and pending file.
