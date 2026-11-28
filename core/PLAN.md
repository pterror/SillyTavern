# The core

Where each decision comes from, the analysis of existing code, and how every feature and extension is expressed on
this core are in `EVIDENCE.md` beside this file.

## What the core is

The core runs code that can reach only what it was given, and holds what it can be given: a kernel, grant, and the
hosts' I/O. Nothing else. Any program runs on it: a chat app, a command-line tool, an HTTP service, a game.

Everything else is a module, including what most programs use: the engine and store, users, the wire, the page host
and the root. A host ships them as modules reached through references like any other, so a program may use them,
others of the same kind (a key-value store, SQL, another store, another wire), or none, and several of a kind can
run side by side. Programs share data through what they're handed, a shared store among them. Everything the app does
(chats, characters, worlds, prompts, backends, settings, the screens themselves) is modules on top, and the app's own
modules have no power an installed extension doesn't. The core knows no word of any domain.

## Terms

- **Module**: code that runs holding a set of references and exports functions, in any language a runtime is installed
  for (Lua, JavaScript and wasm to start).
  A **package** is one or more modules plus a JSON manifest (its needs, exports and schemas), with a canonical
  encoding whose hash identifies it. A shared card carries the packages it depends on, by hash, so it works where they
  aren't installed; blobs by hash keep each copy once.
- **Reference**: an unforgeable handle to something a module may use: another module's export, or a part of a host.
  Holding a reference is the only authority there is; a narrower reference can be made from a wider one, never the
  other way.
- **Host**: the program a module runs in. There are two: the **server** and the **page** (one browser tab).
- **Store**: the server's version store, the host module the app keeps its data in. It holds **entities**, each with named **components** (values); a
  **relation** is a list of entity ids inside a component.
- **Node**: a point in the store's history graph. A value written at a node holds at that node and under it, on that
  branch only. A node can have several parents (a merge).
- **Change**: a write of one component (or one field of it) at a node, made by naming a **change function**, a pure
  function a module exports that takes the old value and an argument and returns the new value.
- **Position**: the place of a change in the store's log. Positions never change and are totally ordered, so "what
  happened after position p" is always answerable.
- **View**: a read a module exports, run at one position; it produces a **value** (a tree of plain data).
- **Operation**: an export a person's action invokes over HTTP through a **route** (method plus path).
- **Composition**: one graph saying which modules exist, what each is handed, which routes and views exist, and what
  is drawn on the page. The **root** is the module that interprets it.
- **User**: the principal everything is owned by and charged to. A **device** is one browser profile; its **cache**
  holds values by content id. A **session** is what one tab shows and states.
- **Content id**: the hash of a value's encoding. Identity is always an id, never display text.

## The parts

```
          programs and their modules (the app's own included)
   ─────────────────────────────── references only ───────────────────────────────
   host modules:  engine · store · users · wire · root      page host · interact
   ─────────────────────────────── references only ───────────────────────────────
   core:          kernel · grant · I/O                      (server and page)
```

Each part defines the interfaces it needs and is handed implementations. No part imports another's implementation,
and no host module is special to the core: each is replaceable, and a program that doesn't use one never loads it.

## The core

### Kernel

Runs a module holding only the references it was given, in a runtime. Runtimes are pluggable; the first are LuaJIT,
V8 isolates for JavaScript and wasm (with fuel) on the server, and on the page compiled JavaScript (from Lua or from
JavaScript) and wasm, all modules in one locked-down realm.

Modules must run as fast as their runtime allows. The server is one Rust process holding the kernel, the store and
the engine, with the runtimes embedded, so a call through a reference crosses no boundary but the one into its
runtime; values pass without encoding wherever both sides can share them; change functions and views run in the
store's process.

Calls through one
reference arrive in order and fail with "gone", "cancelled" or "revoked". A module's work runs as **tasks**: a task
waits only on a call or a promise, a cancelled task cancels what it spawned, and a **budget** (itself a reference)
stops tasks when it runs out. Change functions and views run in a deterministic mode (they can only read), so they
replay.

Isolation is authority only: code reaches nothing but its references. Each install gets its own runtime instance (a
Lua state, a V8 isolate, a wasm instance), which is the unit of memory accounting and of failure. CPU and memory are limited where a budget is handed, by whoever installs
the code. Nothing assumes separate processes.

- A module's environment is built from an allow-list of names, on both hosts; nothing is removed from a full one.
- Budgets are checks the kernel inserts into the code at load, on both hosts. Hooks don't fire reliably in LuaJIT's
  compiled traces, so they are not a mechanism. A built-in whose cost is set by its argument (`string.rep`,
  `table.concat`, padding, joins) is charged by that argument's size.
- `require` loads code from the module's own package only. That code holds no references and needs no grant;
  anything from another package is a reference.
- Revoking a reference revokes every reference narrowed from it.

*Needs:* `Runtime` (load source, run a task, check a budget).

### Grant

Grant mints narrowed references. What an install needs comes from its manifest; the person's review can narrow any
need; decisions are kept by package hash, so an update asks only about what is new or wider; nothing is granted
without the person's answer and no preset ships. Each need says whether its module runs without it: a refused
optional need arrives as absent, and a refused required one refuses the launch, naming it. The text saying what a
grant allows is generated from the reference it mints, by the host that mints it, with its risk. An admin's own grant
is the ceiling for the users they admin.

- The review binds a need to what fills it: which key, which provider, which folder. A binding that doesn't fit the
  need is refused by name, never replaced by a default.
- The person can keep **presets**: named bindings, chosen for an install by rules they write (by what the package is
  and what it needs). A preset only fills the review in; the full list of needs is always shown and the person still
  confirms.
- Every grant can be listed, with what it was used for, and revoked or narrowed at any time.
- The review is a trusted path each host provides (the page's modal, a terminal prompt for a command-line program).
  Nothing a module draws can reach or imitate it. A module may offer grant management in its own screens, but every
  change goes through that path, so no module can widen another's grants or its own.

*Needs:* `Prompt` (each host's trusted path), `Credentials`.

### I/O

On the server: `net` (narrowed to addresses by a test, pinned against DNS rebinding; cookie jars, redirects, streamed
bodies; a secret put through it is inserted for its hosts and scrubbed from replies, and can never be read back),
`clock`, `files`, `proc` (start given programs), `infer` (run a model), `browser` (a headless browser through a given
net), `serve` (accept HTTP), and a program's own arguments, input and output when it is started from a command line.
On the page: audio, the microphone, files the person picks, notifications, and messages to a companion program in the
person's browser. Each mints only narrowed references.

## Host modules

What a host ships beyond the core. The app is built on these; nothing in the core depends on them.

### Engine

The storage underneath the store, in Rust, our own. It appends opaque records to a log in group commits, gives each a
permanent position, and keeps a sorted keyspace of derived entries whose values can be folded on read (counts, maxima,
maps). It checksums every record and block and verifies them on read, recovers from crashes and torn writes, cleans
the log, scrubs in the background, backs up page by page, takes a lock so one process opens a store, encrypts at rest
when the user turns it on (keys from the user's credential or the OS keystore), and keeps memory bounded by constants.
One write path serves every batch size.

*Needs:* nothing.

### Store

Everything with history, under capability scopes.

- **Writes** are changes, applied all or none. When a change is recorded is the writer's choice (each keystroke, each
  finished edit); any run of changes can be **squashed** into one later. Each component declares its **retention**:
  full history, current value only, or expiring. A **revert** re-runs the changes after it; where merged branches
  disagree, reads return every side until a change settles it.
- **Delete** is a change, so it can be undone. **Purge** is a separate action that removes the bytes from the log and
  every run and leaves no record.
- **Schemas** are optional and belong to modules. A schema reads old shapes into the current one (stored data is never
  rewritten) and declares **indexes**: ordered, composite, relation, text, computed, and ordered lists (counted skip
  lists, no fractional keys). Under branching an index keeps base rows plus rows per branch, filtered by ancestry
  through depth jump pointers, so a branch costs nothing until it changes something indexed.
- **Queries** are one condition language: `has`, `is`, `=`, comparisons, `in`, `to` (a relation holds an id), `words`
  (text search), `all`, `any`, `not`, and operators a module defines and checks itself, ordered by any fields; results
  page by a cursor naming the last row. A condition or order no index serves makes the store build that index (reading
  the rows once, in bounded steps, the view shown as not current meanwhile) and keep it current like a declared one.
  Built indexes are kept like a cache within a space limit, least recently used dropped first, weighed by what each
  costs on writes; declared indexes are never dropped.
- **Watches** report, from a position on, every change to what they watch (entities, components, a query's entered,
  left and changed rows). A **tracked read** returns, beside its value, the ranges it read, as something to watch.
- **Blobs** (bytes by content hash) and **holds** (things outside the store, such as a provider's uploaded file) live
  while a kept value names them or a lease lasts.
- Every reference to the store has a **scope**: which nodes, components, entities, and rights. An id outside the scope
  reaches nothing.

*Needs:* `Log` and `Keyspace` (the engine), `Run` (the kernel, for change functions and module-defined operators).

### Users

A user has an identity and credentials, checked by methods handed in (password, basic auth, a trusted proxy's SSO
headers). What users share is shared by scope; bytes two users hold are one blob. Each user has quotas, charged per
reference.

Sessions are reused per device: a new tab takes a session of its device that no open tab has, so the number of
sessions is the most tabs ever open at once on a device, whatever the number of tabs ever opened. A session keeps
what its tab shows and what it states, and follows the tab when another tab or device takes it over.

*Needs:* `Credentials`, the store.

### Wire

The server's operations, taken together, are a resource-oriented HTTP API.

- **Routes** are declared by modules in the composition: method, path template, input schema, and the operation they
  invoke, including callback routes such as OAuth's. The root mounts them and refuses two routes on one path. A route
  the session holds no reference to answers 404.
- **Requests** carry what the person did and the state it was done on (the node, the content id it read); a stale
  precondition answers 409 or 412, invalid input 422, a creation 201 with `Location`. ETags are content ids or
  positions, so conditional requests work everywhere; `/content/{id}` is immutable.
- **Answers**: one request per operation. The answer is the operation's result, then each of this session's views the
  commit changed, as parts of one response. The views a session shows were run as tracked reads, so the wire learns
  what a commit changed by watching what they read. Nothing lists affected views by hand.
- **Pushes**: each tab has one push stream, a long streamed HTTP response, resumed after any disconnect with the
  position it last received. Other tabs' changed views arrive there. The wire is the only thing that sends to a
  session, so no change reaches a tab twice.
- **Sent once**: a value is a tree whose subtrees have content ids. A subtree is sent as its id when the device's
  cache holds it and the id is shorter than the subtree, and in full otherwise. The wire keeps, per device cache, the
  ids it holds (in the store, so this survives restarts); the page reports what it evicts; anything missing is fetched
  by id. A changed view therefore sends only its changed subtrees, and a reconnect sends nothing the device has.
- **Encoding**: binary and schema-driven (no field names on the wire), compressed with one context kept for the life
  of each stream. A view's version is the position it was read at.

*Needs:* `Routes` (the root), `Reads` and `Changes` (the store's tracked reads and watches), `Holdings` (the store),
`Authenticate` (users).

### Page host

- **Runtimes**: every page module runs in one shared worker inside an opaque-origin frame that can't reach the
  network, so calls between modules, in any language, are direct calls. The realm is locked down once (SES's
  `lockdown()`, not its compartments): built-ins outside the allow-list are deleted, the rest frozen, `Function` and
  `eval` tamed. Modules are compiled at install, on the server:
  - Lua, in LuaJIT's dialect without FFI, so a module runs the same on both hosts; a function that can wait compiles
    to a generator; compiled code runs at most 2× slower than LuaJIT.
  - JavaScript: every free name must be on the allow-list, or the module is refused; the module becomes a function
    receiving the allowed built-ins and its references as parameters, so no lookup goes through a proxy; a computed
    key that isn't a constant is guarded (`a[$k(b)]`).
  - Both get the same budget checks as the server's Lua: a loop's cost charged once at its entry from its bounds, a
    check per pass only for `while` loops and recursion.

  Wasm runs with fuel. No module reaches the DOM: modules draw through the display, whose methods the host defines,
  so a method not written is a missing feature, never a hole.
- **Cache**: values by content id in IndexedDB, as much as the browser grants, least recently used evicted and
  reported. A view last seen is shown until the server's answer arrives, never instead of it.
- **Display**: interact's widgets are the element vocabulary; one rich-text constructor takes HTML or markdown and
  sanitizes it; any other element takes plain text; a framed area holds what needs its own DOM, each in its own
  opaque origin with no network. The host's own screens
  (grants, revoking, secret entry, prompts) are a modal no module's display reaches.
- **Edits**: a person's own edit shows at once as pending and is confirmed or undone, visibly, by the answer.
- **Offline**: cached views are shown as not current; actions are held as pending and sent in order on reconnect,
  each with its precondition, and the server applies or refuses each. The page is never an authority.

*Needs:* `Wire` (its client side), `Display` (interact).

### Root

The root is a module like any other; the server runs the one it is configured with, so it can be replaced. It
interprets the composition, a graph whose nodes are modules, needs, calls, steps, routes, views and every element
drawn on the page. A card, an extension and the app's own package each contribute a piece of the graph and
**transforms** of it: insert, wrap, replace or remove any node, or connect two, matched by what nodes are. There are no
predefined slots; anything drawn can be extended because it is a node.

Transforms are ordered by the "after" and "before" conditions each declares, with the person's rules first; a cycle
refuses the composition and names each constraint and who made it; a tie goes by name and is listed. Where a transform
applies is a condition, which the person can widen, narrow or switch off at any level of the settings cascade. Every
composition can be explained: which rule decided each transform.

Each node is placed on the server or the page; anything may run on the page, and the server keeps what is stored and
what is shared.

## How the parts work together

In the app, which uses every host module: a person presses send. The page's module calls an operation; the wire maps the request to its route, authenticates the
user, finds the session, checks the input and calls the operation with references narrowed to that session. The
operation writes changes to the store at the session's node; the commit gets a position. The store's watches tell the
wire which tracked reads the commit touched; the wire runs those views again at the new position, encodes their
values, and sends this tab its answer and the other tabs their pushes, each subtree once. The page puts the values in
its cache and the display draws them. If the connection drops, the push stream resumes from the position the tab last
received.

## Why this meets the criteria

- **Modular, DIP**: each part depends on interfaces it defines; modules reach the core and the host modules only
  through references; a dependency between modules is a reference, reviewed by grant.
- **Fully general, infinitely extensible**: the core runs any program and knows no store, wire, route, view or slot;
  every host module is one choice of its kind, replaceable and optional; within the app, any node of the composition
  can be inserted, wrapped, replaced or removed, and the root itself is replaceable.
- **Zero tech debt**: within each host module, one write path, one query language, one history mechanism, one sender
  per session, one way to draw; no existing code is carried over unless it meets these rules (`EVIDENCE.md`, Existing
  code).
- **The owner's rules**, for the app on the host modules: the server owns logic and data and the page caches and
  renders; one endpoint per operation; nothing sent twice; anything fetchable by id; holdings tracked; resume from the
  position; no event bus (writes go to the store, watches report).

## Build order

Each milestone ends with its tests passing on toy modules, never the app's.

1. **Kernel.** Toy modules can't reach what they weren't handed; cancellation trees; budgets; deterministic replay;
   a seeded scheduler. *Starts now.* The tests cover each LuaJIT escape crescent's sandbox closes
   (`~/git/rhizone/crescent` master, `lib/sandbox/init.lua`): `getfenv`, `setfenv`, `load`, `loadstring`,
   `string.dump`, `newproxy`, `collectgarbage`, `jit`, `ffi`, `debug`, `io`, `os`, `package`; bytecode; metatables on
   anything handed to a module.
2. **Store model**, in memory: the test suite every store must pass. *Starts now*, alongside the kernel.
3. **Engine changes**: stable positions, checksummed reads, one write path, per-run filters, compression, a space
   bound, scrubbing, backups, the lock, encryption, a search index layout without its current write amplification.
   *Starts now.*
4. **Lua-to-JavaScript compiler**: passes LuaJIT's test suite and runs within 2× of LuaJIT. *Starts now.*
5. **I/O and grant**: narrowing can't be escaped; secrets can't be read back. *Starts now*, on the kernel.
6. **Root**: every transform kind, refusals and explanations, drawn elements included. *Starts now*, on the kernel.
7. **Store on the engine**: passes the store model's suite under fault injection and simulation. After 2 and 3.
8. **Wire**: byte tests show nothing resent across answers, pushes, reconnects and restarts, under simulated loss
   and latency. After 2 and 6.
9. **Page host**: toy page modules draw toy views; offline and reconnect. After 4 and 8.
10. **Users**: two users in one store see only their scopes; sessions are reused. After 5 and 7.
11. **Integration**: the app starts with each module removed in turn. Then chat, the first feature, rebuilt on the
    core with its old code deleted.

## Open questions

None. Everything above follows from the owner's requirements and the criteria.
