# Engine core: contract and quality bar

What the core promises its users, how each promise is checked, and the bar the code is held to. The core is the
record log, the derived keyspace and the derivation framework. SillyTavern's derivers (library, tags, books,
history, chat, sessions) and the search index are users of the core: nothing in the core knows a card, a book or a
chat. Where today's code doesn't keep that boundary, it is listed under known violations.

The engine is our own. The owner allowed an existing one on conditions: "fine, use an existing engine without
reintroducing write amplification" (2026-10-17T19:32:48), "and without degrading perf i any usecase" (19:33:17), "wasm
build not required i guess but write amplification is still a concern" (20:36:23).

Marks: **[verified]** read in the code or checked by a test or measurement on 2026-10-18; **[reasoned]** follows
from the code but nothing checks it; **UNTESTED** a guarantee no test checks.

## Concepts

- **Record log** (`src/log/`). Records are appended in commit order by one writer. A record's position (file index
  and offset) is how derived entries name it. Commits that arrive while a sync runs join the next sync (group
  commit). Files are cleaned once their live share falls below `LIVE_FRACTION`: live records are copied to the log's
  end after a `moved` marker, derived entries are repointed through the commit path, then the file is removed, once a
  run holds the entry that says so: a crash can't bring back the state in which it was still to be cleaned.
  Opening replays the log past the newest run's covered position. [verified]
- **Block checksums** (`src/log/sums.rs`). Every read of a record compares its blocks with a crc32c per block,
  held in memory. A finished log file `log-<n>.blk` keeps them in `sums-<n>.crc` beside it, which checks itself. It is
  written when the file is finished, or after one full check of the file against its groups' checksums: at the file's
  first read, or in the background after opening. Without a valid one the file is checked in full again. The checksum
  files are derived. The growing file's checksums are only in memory, made from its groups when the log opens and
  from each write after that. [verified]
- **Extra blocks and the copy** (`src/log/repair.rs`, `src/ecc/`). What damaged log blocks are repaired from:
  5 extra blocks (Reed-Solomon) for every 100, a stretch, so any 5 bad ones of the 105 can be rebuilt. In a finished
  file, `parity-<n>.ecc`, a stretch's blocks are spread over the file (up to 25 MiB of it), so that a run of 205 bad
  blocks can be rebuilt in a file of 16 MiB. In the growing file, `parity-<n>.part`, a stretch is 100 neighbors, and
  the unfinished one has a copy instead, `copy-<first block>.tail`. All are written in the background after a sync (in
  a series of saves up to 0.1 s and one write later, since each write of them slows the saves), read
  back from the log through its checksums; a save never waits for them. They are derived. Nothing in them is
  used unless the result matches the log's checksums: those per block, or the commit group's own when the growing
  file is opened. Before the first append after an opening, what doesn't match the log is deleted, or the store
  doesn't open. [verified]
- **Full check** (`src/full_check.rs`, `src/log/full_check.rs`, `src/keyspace/upkeep.rs`). A thread of its own reads
  everything from the disk in rounds of 30 days: the log files, their checksum files, the extra blocks and the copy, the
  runs and their extra blocks. It repairs log blocks and runs as a read does, and has the background make the rest
  again. A round reads each piece of 256 KiB of a file once, in the order of a hash of the round's seed, the file and the
  piece's number, so the place reached says which are done. A removed file's pieces are gone with it; a new file's
  after the place reached are read in this round, and the others in the next, as is what is appended to a piece already
  read. The pace is the bytes left over the time left, by the clock, so a round catches up when the store wasn't open,
  but at most 1 MiB/s. If that isn't enough, the round takes longer, and the next begins when it is done. The thread
  begins a minute after opening, wakes for each piece and at least once an hour, and stops when the store closes, at the
  latest after a piece. `check.progress` keeps the seed, the place reached and when the round began, saved every 8 pieces
  or once an hour, and on closing; it is derived, and without a valid one a new round begins. [verified]
- **Derived keyspace** (`src/keyspace/`). One shared in-memory buffer of sorted entries, flushed into immutable
  runs; runs merged in tiers of `fan_in`. A value is a `Val`: `Put`, `Del`, or an associative operand (`Add`, `Max`,
  `Map`, `MaxMap`, `AddMap`) folded with what is below it on read and on merge (`val::fold`). Deletions are dropped
  only by a merge that includes the oldest run. [verified]
- **Extra blocks of runs** (`src/keyspace/protect.rs`, `upkeep.rs`, `found.rs`). `run-<lo>-<hi>.ecc` beside a run has a
  checksum for each 4 KiB of the whole run (data, index, filter, footer) and 5 extra blocks for every 100, spread as in
  a finished log file, but over at least 8 stretches: 40 bad blocks in a row (160 KiB) can be rebuilt anywhere, and 320
  (1.25 MiB) inside each full 25 MiB. A flush, merge or bulk load makes them with the run, from the bytes it wrote,
  compared with what the file reads back, and both are durable before anything the run replaces is deleted. A run
  without them, because a crash came between the two or they were damaged or deleted, isn't damaged: it gets them in
  the background, only from blocks that pass their own checksums and join without a gap. No file lists the runs: their
  names do, and an `.ecc` whose range no run has says that a run is lost. [verified]
- **Derivers** (`src/store/derive.rs`). One deriver per record kind, run at commit and at replay by the same code,
  so both produce the same entries. A deriver reads through a `View` (published entries plus the commit's own
  unpublished layers) and emits entries. Target, not yet true: derive plus an associative combine of partial
  results, one implementation at every batch size, writes that don't read first. [reasoned]
- **Bulk load** (`src/store/bulk.rs`, `bulk_records.rs`). Gives the store that commits of the same records in the same
  order would give, or none of them. Workers derive a lorebook with its entries, or 1024 entities of the library, at a
  time, so records go in that order: a load that comes back to one is right but slow. An entry is made in one `add` with
  its values, its one place and that place's value, after its lorebook; more places are commits after the load, and so is
  every kind whose logged form depends on the store (`Deriver::prepares`), except versions of values. Relations go after
  every place of their lorebook. A load of characters, groups or lorebooks is refused at its end if anything else was
  written meanwhile. [verified]
- **Reads.** Point gets, sorted multi-gets, forward and reverse limited scans (pages) over `[start, end)`, all
  against a consistent snapshot of buffers and runs. [verified] A read is bounded by mechanism: "yes but by mechanism
  not based on some arbitrary threshold" (owner, 2026-09-28T14:36:13). Totals: "fast approximate total IFF the perf
  gains make it worth it. for any case where exact is still super fast, then prefer exact" (owner,
  2026-09-28T02:44:58).
- **Search** (`src/search/`) is a user of the core: its postings, term counts and block maxima are derived entries.
  Word pairs: "sure, pairs for short fields are acceptable" (owner, 2026-10-27T05:45:22).

## API surface used by the SillyTavern layer

`Store::open(dir, cfg)`; `Store::commit(records, done)`, whose `done` runs once its group is durable and
published; `Store::snapshot`, whose `Snapshot` serves the store's `Reads` at one state (the binding reads only through
snapshots); reads through a `View`: `get`, `scan_vals`, `scan_vals_rev`, `estimate` (and `Keyspace::get` and the
scans underneath); `Store::stats`; `Store::close` (flushes so runs cover the log). Derivers implement `Deriver`
(`derive`, `partition`, and optionally `prepare` and `expand`, which may change a record before it is laid out).
[verified in `store/mod.rs`, `store/derive.rs`, `keyspace/mod.rs`. `ffi/` adds SillyTavern-specific reads on top, which
belong outside the core]

## C interface

The server loads the library with `bun:ffi` (`binding.js`) and calls six functions (`src/ffi/mod.rs`): `st_version`,
`st_new`, `st_socket`, `st_call`, `st_take`, `st_drop`. `src/ffi/wire.rs` and `wire.js` have the encoding of requests and
answers, and `src/ffi/ops.rs` the operations. Whoever changes either raises `VERSION` on both sides.

- **Port.** Each realm (the server, a worker, a test file under `--isolate`) opens one. It has a queue of answers and
  notices, and a socket that gets a byte when the queue stops being empty. Where there are no socket pairs (Windows) the
  engine calls a function instead, and refuses to run in a worker: that call would crash the process once the worker is
  gone.
- **Memory.** The caller owns both buffers of a call and the engine uses them only during it. What the engine keeps for
  JavaScript has a number, never an address, and an unknown number is refused.
- **Order.** The notice of a write comes before its answer, so whoever awaited a commit finds everything that watches
  the store told. Notices that nobody took yet become one; past 100,000 changed keys it says that anything may have
  changed.
- **Reads answered in the call.** The first of the reads sent together is answered at once if all it needs is in
  memory: no file is opened or read, a lock is tried for 10 µs, and after 200 µs or 256 KiB an engine thread does the read
  instead. Reads take at most about 1 ms of a turn of the event loop that way (`Port.read` in `binding.js`).
- **Panics** fail the store: what is outstanding and every later call get the panic's message, and closing still works.
  Reopening replays the log. A panic in a read fails only that read.
- **Closing** answers once the store's files are closed and its directory can be opened again. Opening waits for a close
  that was asked for before.
- **Text** is UTF-8 on both sides. A lone surrogate from JavaScript, or in data stored before, becomes U+FFFD, which is as
  long, so byte offsets hold. Imports are repaired first (`src/well-formed.js`).

Checked by `ffi::tests`, `store::direct_tests` and `binding.test.js` (kills, workers, `--isolate`, collected stores, memory).
[verified on Linux x64 only]

## Guarantees

| # | Guarantee | Checked by |
|---|---|---|
| G1 | **Durability.** When `commit` resolves, its records are synced; a crash after that never loses them. | `log::tests::concurrent_commits_share_syncs`, `store::tests::replay_restores_acknowledged_commits`; fault injection: `store::fault_tests::crash_at_any_operation_keeps_acknowledged_commits` (a crash at every single I/O operation of a workload that commits, flushes, merges and cleans, under simulation, unsynced bytes then cut at a seeded point; reopened, the store holds whole commits including every acknowledged one), `torn_write_crash_keeps_acknowledged_commits` [verified] |
| G2 | **No invented data.** After a crash, opening yields exactly the whole groups written; a torn or damaged tail is dropped, damage before whole groups refuses to open and changes nothing, naming the file and the bytes. Both after what the extra blocks and the copy can restore (G16). A damaged last group that isn't in them can't be told from one that was cut short, so it is dropped as well, even if its commit was acknowledged. | `log::tests::truncation_reopens_to_whole_groups`, `damage_before_whole_groups_fails_open`, `corrupted_last_group_is_dropped`, `log::repair_tests::a_last_save_is_restored_only_if_it_was_copied` [verified] |
| G3 | **A failed write or sync stops the store**: no later commit is acknowledged until reopen (`LogError::Failed`, `StoreError::Failed`), reads keep returning what was acknowledged, and background work that writes through commits (cleaning) stops too. | `store::fault_tests::failed_write_or_sync_stops_commits`, `full_disk_stops_commits` (EIO / ENOSPC at every I/O operation of the workload, log and runs), `cleaning_stops_after_failed_write` (a cleaning loop without end, fixed here); cleaning goes on after a crash: `cleaning_goes_on_after_a_crash_that_follows_a_removal`, `cleaning_skips_files_that_are_gone` [verified] |
| G4 | **Merging, flushing and cleaning are invisible**: every read returns the same values before, during and after them. | `keyspace::tests::reads_merge_buffers_and_runs`, `added_maps_survive_flush_merge_reopen`, `store::tests::derived_values_follow_commits`, `cleaning_drops_replaced_records`, `history_tests::read_modify_commits_survive_cleaning`, `carriers_tests::queries_during_moves_match_settled`; randomized: `keyspace::model_tests::random_ops_match_model` (every value kind, commits of random sizes, gets, pages up and down, snapshots held across writes, flushes, merges and reopens at random points, against a plain model), `history_tests::random_history_matches_model` (with cleaning), and the seedable `chat_tests`/`tags_tests` model runs. Each also runs **simulated** (`Executor::simulated`): the seed fixes how every background step (sync, flush, merge step, cleaning, fold, carrier move) interleaves with the operations, so a failure replays exactly (`ST_SIM_SEED`); `simulated_seed_replays_exactly`, `simulated_store_run_replays_exactly`. With b537dfe83 reverted the simulated keyspace model fails at seed 1, step 56. Steps are atomic under simulation: interleavings inside two steps running at once on real threads are not explored. [verified] |
| G5 | **A limited scan returns fewer than `limit` entries only when the range holds no more.** | `keyspace::tests::scan_continues_past_cut_page` (b537dfe83), `buffer_removed_maps_hide_run_maps`; randomized: `keyspace::model_tests` churns never-used keys (values set then undone in one commit) and pages over them before a flush — with b537dfe83 reverted it fails at seed 1, step 11 [verified] |
| G6 | **A commit sees only what came before it**: derivers read published entries plus earlier groups and the commit's own earlier records; a commit's per-job read memo never serves a value changed since. | `store::tests::concurrent_commits_see_earlier_commits`, `history_tests::read_modify_commits_survive_cleaning` (b988ddcd3) [verified] |
| G7 | **A commit that can't apply writes nothing.** | `store::tests::failed_commit_writes_nothing` [verified] |
| G8 | **Memory is bounded by constants** independent of data: buffer B, block cache C, one top index block per run, the checksums of 1024 log files (16 MiB), and 32 MiB of records read or written last, for all stores together (`log/records.rs`). | `keyspace::tests::shared_pool_stays_in_budget`, `cache::tests`, `tests/bulk_budget.rs` (bulk path only). Top blocks per run and the cache's bound under load: **UNTESTED** |
| G9 | **Space is bounded**: total bytes ≤ k × live bytes. | **UNTESTED, and violated**: 35% of the baseline's runs were dead (measured); no bound is stated or enforced until the merge triggers land. |
| G10 | **Cost bounds**: a point get reads O(levels) blocks per run; a page reads O(limit) entries plus a few blocks per run; commit cost per record is flat in commit size. | `narrow_page_down_reads_few_blocks`, `range_estimate_is_cheap_and_close`, `store::tests::page_reads_own_entries_up_to_limit` (a8450f2e8). Point-get blocks per run, log record read cost: **UNTESTED** |
| G11 | **A batch never costs more per item than single writes.** | Measured only (`examples/commitsize.rs`, a8450f2e8: 44–49 µs/record from 500 to 32k records). No test asserts it across sizes beyond G10's page bound: **UNTESTED** as a test |
| G12 | **Replay derives exactly what commits derived.** Background work may be further behind at replay than it was at the commit, so no record is refused for how far that work is, and it ends the same however late it runs. | Same deriver code at both (`derive.rs`); `replay_restores_acknowledged_commits`, `bulk_load_derives_like_commits`, `convert_tests`, `bulk_entries_tests` (random lorebooks against commits and against a replay, faults); who is in a chat, a character's chats and the state of a point against a slow reading of the same data, also after faults: `who_tests`; background work late or at once: `who_tests::background_work_that_is_late_ends_the_same`, `bin_tests::lists_changing_while_restoring_are_like_after` [verified] |
| G13 | **Opening is bounded**: footers and top blocks plus the log tail. | `store::fault_tests::opens_after_crash_with_full_log_tail` (ignored; by hand): a crash with a full `LOG_BYTES` tail, 63.6 MB of 264k text values, opens in 7 ms and is ready in 0.75 s (measured). Heavier derivers replay slower per byte (history records were ~4.3 s per 1.6 MB before a8450f2e8/b988ddcd3; not re-measured). Not asserted as a bound in CI |
| G14 | **A snapshot reads one state**: every read through a `Store::snapshot` sees the state it was taken at, however many commits, flushes, merges and cleanings land while it is held; a cleaned log file is removed only once no snapshot older than its records' move is held. | `store::tests::a_snapshot_reads_one_state_across_commits_and_cleaning` (with the hold-back removed it fails reading a removed file) [verified] |
| G15 | **Damaged log data is never returned or copied as good.** A read that touches a block that doesn't match its checksum, or that the disk doesn't return, and that can't be repaired (G16) fails with the log file and offset (`LogError::Damaged`); the rest of the file still reads. A batch of cards, keys, books, messages or sessions gives the damage per item, with its id; a damaged message still has its place in the tree, an overview gives a `damagedEntry` cell and an entry's page `damaged`, and moving a session to or past a damaged message works. A commit that needs a damaged record to apply is refused, except that a damaged character, history, lorebook or entry goes to the recycle bin, comes back from it and is erased like any other (`store::unreadable`). An entry's title, keys or names of more than 1 KiB that can't be read are left out of the lists by key, name and title once it comes back. Cleaning never copies a damaged record nor removes a file that holds one, and goes on with the other files. Damage in log data that opening must replay refuses to open. **The exception** is a finished file that already failed its first full check: its records stay readable but are never copied, and are marked `unverified` where the reader gets an object, and the file is marked as damaged in its checksum file. `Store::stats` lists damaged files (`damagedLogFiles`), which the server logs; the number of records in one is a minimum if its structure is broken. Which of them are wrong isn't known. | `store::damage_tests` (one bit flipped in finished and growing files and in a bulk load, before and after the first check, for reads, batches, commits, cleaning and replay; torn, missing, foreign and damaged checksum files), `damaged_entries_tests` (lorebooks and entries through the bin against a store without damage), `damaged.test.js` [verified] |
| G16 | **Damaged log data is repaired when it is found**, by a read, cleaning, a check or an opening: up to 5 bad blocks in a stretch always, more never silently (G15). Repaired blocks are written back in place and synced; only bad blocks are written, so a crash meanwhile loses nothing. If the disk refuses the write, or the store is open read-only, reads get the right data and repair it again each time; an opening whose repair of the growing file is refused fails. `Store::stats` lists repairs since the opening (`repairedLogFiles`), which the server logs. **Not covered**: a file that failed its first check, what the background hasn't protected yet (a last save, or files finished shortly before closing, until after the next opening), and a stretch that gets more than 5 bad blocks between two reads of the full check, which are up to 60 days apart. | `log::repair_tests` (random damage to every kind of file against the original records; 1 to 6 bad blocks per stretch; runs; cut and missing files; old copies and extra blocks; every fault at every operation of protecting and of repairing), `log::full_check_tests` (damage in every kind of file that nothing reads, against the original files; every fault at every operation; files removed meanwhile; extra blocks that couldn't be written), `full_check_tests` (the order, the pace, closing and crashes, files that come and go, damaged progress), `store::damage_tests` (replay, cleaning, bulk load, files without extra blocks), `store::fault_tests::damage_after_a_crash_is_repaired_or_reported`, `damaged.test.js` [verified] |
| G17 | **Damaged runs are repaired when that is found**, by a read, a merge, a full check or an opening, as in G16: bad blocks, a cut or extended file, and a small missing file (up to 160 KiB). What can't be repaired is an error that names the run (`KsError::Corrupt`), never wrong data: a read of that part fails, a damaged footer or top block or a missing run refuses to open, and merges leave the run out until the next opening. `Store::stats` lists runs repaired and damaged since the opening (`repairedRunFiles`, `damagedRunFiles`), which the server logs. **Not covered**: more than 5 bad blocks of a stretch between two reads of the full check, damage while a run has no extra blocks, the newest run missing together with its `.ecc` (then only the log can tell), and the footer's count of deletions, which only decides when to merge, until the full check. | `keyspace::protect_tests` (random damage to every kind of file against the original data; a bad bit in each part; 40 neighbors everywhere; 5 and 6 per stretch; wrong lengths; missing files; every fault at every operation of flushing, merging, repairing, protecting and checking, then damage after a crash), `store::fault_tests::damage_to_runs_after_a_crash_is_repaired_or_reported`, `store::damage_tests` (an open store, bulk load), `damaged.test.js` [verified] |
| G18 | **Background work that fails is reported, and holds up only what needs it.** Each piece of the work that commits leave to do later (merging tags, indexing the carriers of tags, depths, deleting and hiding messages, erasing histories and lorebooks, relations to deleted entries) has an entry in the keyspace until it is done. A piece whose step fails writes nothing and keeps its entry. It isn't tried again until the store is next opened. Meanwhile the others go on, except those that need it done: of deleting, hiding and depths, the rest of the same kind in the same chat or character, and hiding also waits for deleting; erasing a lorebook waits for the histories its deletion erases. `Store::stats` lists what failed and why, once each (`failedSteps`), with tightening of the search index and cleaning of the log, and the server logs it. A failed write (G3) or a panic isn't listed: it stops the whole store, which every later call says. | `store::background_tests` (spoiled entries of a deletion, depths, an erased history and relations; again after reopening), `bin_tests::settle` (every test that waits for background work fails on a piece that failed), `damaged-log-files.test.js` [verified] |
| G19 | **A store in another format is refused with a message that says so, and nothing in it is changed.** `keyspace::run::FORMAT` is the one number for the records of the log, the runs and the entries derived from the log; every change of any of them raises it. The file `format` in the store's directory names it, and is read before anything else once the lock is held: an engine can't tell a record it doesn't know from one that was cut short, and would cut the log there. A store that lost that file is taken for the format its runs name; without runs it is refused too. | `store::format_tests` (older and newer, with runs and with only a log, opened to write and to read; what a stop during a merge or a bulk load leaves) [verified] |

## Quality bar

| Practice | Today | Missing |
|---|---|---|
| Deterministic simulation of concurrency and crashes (seeded scheduler driving commits, flush, merge, clean, crash) | `Executor::simulated` (`keyspace/exec.rs`): no threads; every wait runs queued steps picked by the seed (per seed, background prompt or lagging; a wait with nothing to run panics as a deadlock, 500k steps on one executor as a livelock). The keyspace, history, chat, tags and carriers model tests run simulated (`ST_SIM_SEED`, `ST_SIM_SEEDS`); crashes and I/O faults at every operation in `store::fault_tests`. | Steps are atomic: races between the lines of two steps running at once are not explored (that needs a scheduler inside the locks). The simulated carriers test did not reach the b537dfe83 failure in 12 seeds with the fix reverted (the keyspace model does). |
| Model-based tests against a trivial reference model | Fixed scripts in places (`keyspace/tests.rs`, `store/tests.rs`, `library_tests.rs`, `tags_tests.rs`, `books_tests.rs`, `carriers_tests.rs`, `searched_tests.rs`, `state_tests.rs`); seeded random sequences in `keyspace::model_tests` and `history_tests::random_history_matches_model`; `chat_tests` and `tags_tests` models take `ST_MODEL_SEED`; `places_tests` (entries shared between lorebooks, taken out, copied, in the recycle bin and erased) compares with a slow reading and with a store made directly. `ST_MODEL_SEEDS`/`ST_MODEL_BASE`/`ST_MODEL_STEPS` lengthen runs. | Random models for the library and search; crashes (not only clean reopens) at random points. |
| Fault injection | `crate::faults`: every write of a log file, its checksums, extra blocks and copy, and of a run, sync, directory sync, rename, removal and truncation passes a hook (compiled to nothing outside tests); `make_unreadable` gives a file bad sectors. `store::fault_tests` injects EIO, ENOSPC, torn writes and crashes at each operation of a workload (default 40 points × 2 seeds; `ST_FAULT_POINTS`, `ST_SIM_SEEDS`, `ST_FAULT_AT` for every point and replay), after a crash cutting unsynced bytes at a seeded point. Also truncation and corruption of log files (`log/tests.rs`, `store/damage_tests.rs`), missing runs, a crash during bulk install. | A rename or a new file lost because its directory wasn't synced is not modelled; the bulk path's own I/O (`write_staged`, moving the log files) has no hooks. |
| Fuzzing every decoder | Seeded byte-mutation harnesses (no cargo-fuzz on this toolchain): `keyspace::fuzz_tests` (values and map/count encodings round-trip; blocks, also with the checksum recomputed over the damage, under every cursor; whole runs and footers), `log::tests::fuzz_damaged_log_files` (item-by-item scans decoding and stepping over, and opening). `ST_FUZZ_SECS` sets the length. | Coverage-guided fuzzing (cargo-fuzz needs nightly); the encodings decoded above `log::format` (chat and session values, JSON fields). |
| Benchmarks tracked over time | `examples/` and `tests/` measurement programs (`commitsize`, `measure`, `edits`, `chat`, `histories`, `library`, `search`), run by hand. | Recorded baselines on realistic data and a regression check. |
| No known correctness bug ships | Not met until b537dfe83: the scan bug was in production. | A rule enforced at review. |
| Every fix with a deterministic regression test | b537dfe83, a8450f2e8 and today's keyspace/store/log fixes each added one; simulation makes interleaving bugs replay by seed (the keyspace model fails b537dfe83's bug at seed 1, step 56, every time). | Not yet a rule. |

Enforced cost budgets are not part of the bar. To "It may need enforced cost budgets", the owner: "waste of quota"
(2026-10-17T08:43:05); on cost-bound tests: "it's a bandaid, i don't see how it's acceptable" (2026-10-18T16:55:50).

## Known violations and open items

- **No per-run filters.** Every point get probes every run (14 on the baseline); ~70% of gets find nothing in any
  run (measured). Partitioned filters through the block cache would bound it; resident filters would cost ~520 MB.
- **No block compression.** The same data takes 10.5 GB in RocksDB with LZ4/ZSTD against 18.1 GB here (measured).
- **Record identity is unstable under cleaning.** Positions change when records move; change ids and feed cursors
  can't be positions. Design: a stable sequence number per record and one index to its current position.
- **Garbage collection.** Size-ratio and deletion-density triggers merge everything into the oldest run, in bounded
  steps (e3c514d22, b8e05ab75); the log's cleaning threshold is unchanged, and the space bound has no test.
- **Keys built from mutable values** churn: each change deletes one key and writes another. Inherent where the read
  pages by the changing value or looks up by it (library orders by sort key; session recency indexes by last
  activity; who is at or remembers a message), which a stable key could serve only by scanning everything; garbage
  collection bounds what they leave. Free entry keys are keyed by their interval's end, which taking the lowest
  free key leaves as it is (before: by start, 21× more dead keys than live, measured).
- **Message heads** (MSG_TEXT, MSG_VALUE) are still split by kind, as entity heads were before `key::HEAD`.
- **Runs can't be made again from the log** once a file was cleaned: cleaning copies only records an entry still points
  at. The effect of others is then only in the runs: `messagePlace` (the order of alternatives and openings),
  `relationPlace` (the order of relations), `userPosition`, where a tab is and was (`leaf`, `sessionPlace`), every restore from the bin, whose `binned` can still be in
  an older file, and every deletion, whose target can be. A moved record also comes after records
  that depended on it, and the token cache was never in the log. A run damaged beyond its extra blocks (G17) loses them.
- **Search layout.** 5.5 GB live: block maxima for one-document terms, a dictionary per lorebook, stored prefixes
  (measured). Standard layouts store bounds only for terms with ≥128 documents (sourced; estimate reasoned).
- **The boundary.** History, books, library and tags logic live in `src/store/` beside the core, and `bulk.rs`
  duplicates the write path (2,254 lines); `ffi/` carries SillyTavern reads.
