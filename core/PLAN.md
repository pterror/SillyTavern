# The architecture

Where each decision comes from is in `EVIDENCE.md` beside this file: the four roots (A–D, EVIDENCE §1.0) and the bar (R1); the R-numbers each section names are the consequences and standing decisions §1.0 traces to them.

## Zero core (R1, R12, R13, R14, R16)

Nothing is privileged ("zero core; everything is composable", with the open-sets rule, owner, 2026-09-30; "App nodes
zero core", 2026-11-14). There is no core, no host tier and no layer that parts stand on. Everything is a **part**: it
offers interfaces (its exports) and needs interfaces (references it must be handed), and is composed with other parts
through those interfaces only. Any part can be replaced by another offering the same interface, wrapped, or left out;
every set (of parts, interfaces, kinds, levels) is open. That holds for what runs code, how references cross a
boundary, grant, the store, what runs first, and the app's own parts alike. No part names a domain word except the
parts of that domain.

The two mechanisms R12 names, isolated execution and capability references, are interfaces like the rest: every
runner offers the first, every boundary the second.

Composing costs nothing (R26, R25): parts placed in the same runner call each other directly, a boundary exists only
where the composition puts one, and values cross without encoding wherever both sides can share them. Nothing costs per
item, per row or per boot; memory is bounded independent of corpus size; nothing runs at idle.

## Terms

- **Part**: code that runs holding a set of references and exports functions. A **package** is one or more parts plus
  a JSON manifest (its entrypoints, each with its own needs; its exports and schemas), with a canonical encoding whose
  hash identifies it (R17).
- **Reference** (R17): an unforgeable handle to an export of a part. Holding one is the only authority there is; there
  is no lookup by name; a narrower reference can be made from a wider one, never the other way; revoking one revokes
  every reference narrowed from it.
- **Runner**: a part that runs other parts (LuaJIT, wasm, JavaScript, a native process). Which runner runs a part is
  set by the composition.
- **Starter**: the part the operating system or the browser runs. It holds what the process was given (files,
  sockets, the clock, processes; in a browser the display, input, audio, the GPU) as references and runs a
  composition. A different starter is a different process model.
- **Composition** (R16): data saying which parts exist, which runner runs each, what each is handed, and how parts
  connect. There is no resolver, registry or container (R6): what a part is handed is an edge in the data.

## How a part runs (R15, R18, R3)

A runner runs a part holding only the references it was handed. A part's work runs as **tasks**: a task waits only on
a call or a promise, a cancelled task cancels what it spawned, and a **budget** (itself a reference) stops tasks when
it runs out. Calls through one reference arrive in order and fail with "gone", "cancelled" or "revoked". Change
functions and views run read-only with no task, so they replay; any part is deterministic when what it holds is (a
tick clock, seeded randomness), so a simulation replays too.

What a runner guarantees for the parts it runs:

- **Reach**: a part reaches nothing but its references. Its environment is built from an allow-list of names, never by
  removing names from a full one. In LuaJIT that excludes, among others, `getfenv`, `setfenv`, `load`, `loadstring`,
  `string.dump`, `newproxy`, `collectgarbage`, `jit`, `ffi`, `debug`, `io`, `os`, `package` and bytecode, and nothing
  handed to a part carries a metatable (crescent `lib/sandbox/init.lua` closes each). `require` loads code from the
  part's own package only; that code holds no references.
- **Budgets**: checks the runner inserts into the code at load; hooks don't fire reliably in LuaJIT's compiled traces.
  A loop is charged once at its entry from its bounds, a check per pass only for `while` loops and recursion; a
  built-in whose cost is set by its argument (`string.rep`, `table.concat`, padding, joins) is charged by its size.
- **Failure and memory**: each install gets its own instance (a Lua state, an isolate, a wasm instance, a process),
  the unit of memory accounting and of failure.
- **Speed**: as fast as the runtime allows; Lua on the server is LuaJIT, on the page compiled to JavaScript within 2×
  of LuaJIT (R15); pure computation libraries are wasm.
- **Threads**: a part can be placed on its own thread or worker; calls between threads pass immutable values by
  sharing and byte buffers by transfer.

Everything runs native first with a wasm fallback, on every platform including mobile (R49).

## The parts the app is composed of

Parts like any other. The app uses all of them; another program uses what it needs.

### Grant (R17, R46, R48)

Mints narrowed references from the ones it was handed. What an install needs comes from its manifest; each need says
whether its part runs without it, and why, in its own words, shown apart from grant's text. A refused optional need
arrives as absent; a refused required one refuses the launch, naming it. The person's review can narrow any need;
decisions are kept by package hash, so an update asks only about what is new or wider; nothing is granted without the
person's answer; no preset ships, and presets and first-match rules are written only from grant's own screens. The
text saying what a grant allows is generated by the part that mints the reference. The review, revoking and secret
entry are drawn where no other part's display reaches (the page's modal, a terminal for a command-line program). An
admin's own grant is the ceiling for the users they admin.

### Engine (R26, R27, R5)

Storage in Rust, our own. It appends opaque records to a log in group commits, gives each a permanent position, and
keeps a sorted keyspace of derived entries whose values can be folded on read (counts, maxima, maps). It checksums
every record and block and verifies them on read, recovers from crashes and torn writes, cleans the log, scrubs in
the background, backs up page by page, takes a lock so one process opens a store, encrypts at rest when the user turns
it on, and keeps memory bounded by constants. One write path serves every batch size.

### Store (R19–R24, R28, R31–R33, R52)

Everything with history, under scopes. Entities have named components (values); a relation is a list of entity ids in
a component. A node is a point in the history graph (a merge has several parents); a value written at a node holds
there and under it, on that branch only.

- **Writes** are changes, applied all or none, each naming a change function (a pure function a part exports: old
  value and argument to new value) that the store runs against the current value. When a change is recorded is the
  writer's choice; any run can be squashed later. Each component declares its retention: full history, current value
  only, or expiring. A revert re-runs the changes after it; where merged branches disagree, reads return every side
  until a change settles it. Every change has a permanent position.
- **Delete** is a change and can be undone; **purge** removes the bytes and leaves no record.
- **Schemas** are optional and belong to parts: a schema reads old shapes into the current one (stored data is never
  rewritten) and declares indexes (ordered, composite, relation, text, computed, ordered lists as counted structures
  with rank and select). Under branching an index keeps base rows plus rows per branch, filtered by ancestry, so a
  branch costs nothing until it changes something indexed.
- **Queries** are one condition language (`has`, `is`, `=`, comparisons, `in`, `to`, `words`, `all`, `any`, `not`, and
  operators a part defines and checks itself), paged by a cursor; large work runs in bounded steps, every
  intermediate state valid, blocking no other writes.
- **Watches** report, from a position on, every change to what they watch, from any cause; a tracked read returns the
  ranges it read. There is no event bus.
- **Blobs** (stored once by content hash; imported files never written back) and **holds** live while a kept value
  names them or a lease lasts.
- Every reference to the store has a scope: nodes, components, entities, rights. An id outside it reaches nothing.

### Latest (R29)

Keys holding only their last value: caches, progress, a job's record. Changes are change functions on the current
value; a value can expire or be evictable. One on the server, one per page device. No setting is kept in it.

### Users (R30, R41, R43)

A user is the principal everything is owned by and charged to, with credentials checked by methods handed in. What
users share is shared by scope; quotas are charged per reference; deleting a user drops what is theirs. Nothing
assumes a single user or tab: a chat two users' scopes include is multiplayer. A device is a random UUID; a session is
what one tab shows and states, server state, independent per tab, reused per device, and it follows its tab when
another tab or device takes it over.

### Net, files, clock and the rest (R44, R48)

Each narrows what the starter holds. Net: narrowed to addresses by a test, pinned against DNS rebinding; a secret is
put through it, inserted for its hosts, scrubbed from replies, never read back. Others as a composition needs them:
files, a tick clock with deadlines, starting programs, running a model, a headless browser, datagrams, a command
line's arguments and streams; in a browser, a graphics surface, timestamped input, audio, low-latency peer messages,
picked files, notifications. Tools and scripts run on the server; only what needs the browser runs there.

### Wire (R34–R40, R45)

A part's operations (exports a person's or a program's action invokes) are a resource-oriented HTTP API; a command
line, a script or another part holding a reference calls the same exports directly.

- **Routes**: declared in the composition, one per operation, never a combined dispatch; two on one path refused; a
  route the session holds no reference to answers 404.
- **Requests** carry what the person did and the state it was done on, never state or values the server computes; a
  stale precondition answers 409 or 412, invalid input 422, a creation 201 with `Location`. ETags are content ids or
  positions; `/content/{id}` is immutable. Identity is always an id, never display text.
- **Answers**: one request per action, carrying what that use needs; the answer is the result, then each of this
  session's views the commit changed, as tracked reads.
- **Pushes**: one stream per tab, resumed from the position it last received. The wire is the only sender to a
  session, so nothing reaches a tab twice.
- **Sent once**: a value is a tree whose subtrees have content ids; the wire tracks what each device holds; a subtree
  the device holds is sent as its id; anything missing is fetchable by id. Large answers stream.
- **Encoding**: compact, binary and schema-driven, compressed with one context per stream; built for 2G over VPN with
  heavy loss as well as localhost.

### Page (R39, R42, R46, R47)

- **Runner**: page parts run in a worker inside an opaque-origin frame that can't reach the network, in a realm locked
  down once (SES's `lockdown()`), so calls between parts are direct calls. Parts are compiled at install: Lua in
  LuaJIT's dialect without FFI; JavaScript with every free name on the allow-list, receiving its built-ins and
  references as parameters, computed keys guarded. Wasm runs with fuel. Crescent's `lib/lua2ts` is prior art and test
  material for the compiler.
- **Display**: parts draw through it, never the DOM. interact's widgets are its vocabulary, as they are; a gap is fixed
  in interact. One rich-text constructor takes HTML or markdown and sanitizes it; any other element takes plain text; a
  framed area, in its own opaque origin with no network, holds only what needs a DOM library not adapted to it.
- **Cache**: values by content id in IndexedDB, weighed by use, no arbitrary size; copies kept deliberately to read
  ahead over slow links.
- **Edits**: a person's own action shows at once as pending and is visibly confirmed or undone by the answer.
- **Offline**: cached views are shown as not current; actions are held and sent in order on reconnect, each with its
  precondition. The page is never an authority.

### The app's composition (R16, R50–R54)

A part interprets the app's composition: a graph whose nodes are parts, needs, calls, steps, routes, views and every
element drawn. A card, an extension and the app's own package each contribute a piece of the graph and transforms of
it (insert, wrap, replace, remove, connect), matched by what nodes are; no predefined slots, no hooks. Order by the
after/before conditions each declares, the person's rules first; a cycle refuses the composition and names each
constraint and who made it; a tie goes by name and is listed. Scope is a condition the person can change at any level
of the settings cascade. Every composition can be explained. A shared card carries the packages it depends on, by
hash. Every removable feature installs from a catalogue of official packages.

## Why this meets the criteria

- **Zero core**: no part is privileged; runners, reference boundaries, grant, the store and the starter are
  replaceable like the app's own parts; every set is open.
- **Fully general** (R53): any program is a composition: the app; a headless service with no page parts; a game of a
  runner, a tick clock, a graphics surface, input and audio, deterministic through what it holds.
- **Modular, DIP**: each part depends on interfaces it defines; a dependency between parts is a reference.
- **Zero tech debt**: one write path, one query language, one history mechanism, one sender per session, one way to
  draw; no existing code carried over unless it meets these rules (EVIDENCE, Existing code).

## Build order (R2, R9)

Each milestone ends with its tests passing on toy parts, never the app's; logic tested without a browser; suites
under a minute.

1. References and the LuaJIT runner: each escape above tested; cancellation trees; inserted budgets; replay.
2. Store model, in memory: the suite every store must pass.
3. Engine changes: stable positions, checksummed reads, one write path, per-run filters, compression, a space bound,
   scrubbing, backups, the lock, encryption, a search index layout without its write amplification.
4. Lua-to-JavaScript compiler: LuaJIT's test suite, within 2× of LuaJIT.
5. A command-line starter, grant and net: a toy package runs from its manifest, its needs reviewed at a terminal;
   narrowing can't be escaped; secrets can't be read back.
6. The app's composition: every transform kind, refusals and explanations.
7. Store on the engine: the store model's suite under fault injection and simulation. After 2 and 3.
8. Wire: nothing resent across answers, pushes, reconnects and restarts, under simulated loss and latency. After 2, 6.
9. Page: toy page parts draw toy views; offline and reconnect. After 4 and 8.
10. Users: two users in one store see only their scopes; sessions reused. After 5 and 7.
11. Integration: the app starts with each part removed in turn; then chat rebuilt, its old code deleted.

## Not settled by the requirements

- How a native part is isolated where the OS offers no sandbox (the review saying it holds what its process holds is
  the fallback).
- What keeps the store nodes of every tab and device ever seen from piling up (state-model, open).
