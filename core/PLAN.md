# The architecture

## Zero core

Nothing is privileged. There is no core, no host tier and no layer that parts stand on. Everything is a **part**: it
offers interfaces (its exports) and needs interfaces (references it must be handed), and is composed with other parts
through those interfaces only. Any part can be replaced by another offering the same interface, wrapped, or left out;
every set (of parts, interfaces, kinds, levels) is open. That holds for what runs code, how references cross a
boundary, grant, the store, what runs first, and the app's own parts alike. No part names a domain word except the
parts of that domain.

Isolated execution and capability references are interfaces like the rest: every
runner offers the first, every boundary the second.

Composing costs nothing: parts placed in the same runner call each other directly, a boundary exists only
where the composition puts one, and values cross without encoding wherever both sides can share them. Nothing costs per
item, per row or per boot; memory is bounded independent of corpus size; nothing runs at idle.

## Code, libraries, the API

- Everything is code, and every part is a library: general, and useful to any program that needs what it does. It
  may need other libraries' interfaces handed to it, but it is never a fragment that works only as part of one whole.
  No library is designed for the app or named for one of its features; a feature of the app is a use of general
  libraries.
- Libraries are user content, whoever wrote them; the ones described here are content like any other.
- Everything is hackable: any piece of any program can be replaced, wrapped or read by the person running it.
- A library's API is its code: its exports, their names and their types. The API is the mental model: what a person
  thinks in is what the API offers. Anything else that presents the API (a command line, HTTP, a UI) is derived from
  that code, never a second declaration of it.
- The UI is a projection of the API: layouts its author builds from interact's widgets, bound to the API's values and
  operations. It holds no business logic: it shows what the API gives it and sends back what the person did, so it
  can be rewritten without understanding the domain. An optimistic result comes from running the library's own
  change function on the cached value, never from logic in the UI. Its own interaction state (focus, scroll, selection) is its own.
- The libraries together are a headless engine usable by any program, a game included, and scale to 10¹⁰–10¹³ items.

## Terms

- **Part**: code that runs holding a set of references and exports functions. A **package** is one or more parts plus
  a JSON manifest (its entrypoints, each with its own needs; its exports and schemas), with a canonical encoding whose
  hash identifies it.
- **Reference**: an unforgeable handle to an export of a part. Holding one is the only authority there is; there
  is no lookup by name; a narrower reference can be made from a wider one, never the other way; revoking one revokes
  every reference narrowed from it.
- **Runner**: a part that runs other parts. Which runner runs a part is set by the composition.
- **Starter**: the part the operating system or the browser runs. It holds what the process was given (files,
  sockets, the clock, processes; in a browser the display, input, audio, the GPU) as references and runs a
  composition. A different starter is a different process model.
- **Composition**: code that builds a program from parts: each part is handed what it needs as arguments and returns
  what it offers. There is no resolver, registry, container or interpreter, and no central list of parts; a
  composition is built from smaller compositions the same way.

## How a part runs

A runner runs a part holding only the references it was handed. A part's work runs as **tasks**: a task waits only on
a call or a promise, a cancelled task cancels what it spawned, and a **budget** (itself a reference) stops tasks when
it runs out. Calls through one reference arrive in order and fail with "gone", "cancelled" or "revoked". Change
functions and views run read-only with no task, so they replay; any part is deterministic when what it holds is (a
tick clock, seeded randomness), so a simulation replays too.

What a runner guarantees for the parts it runs:

- **Reach**: a part reaches nothing but its references. Its environment is built from an allow-list of names, never by
  removing names from a full one; nothing that reaches outside (reflection, code loading from strings or bytecode,
  native interfaces, the runtime's own internals, I/O) is on it, and nothing handed to a part exposes a way around it.
  Loading code reads from the part's own package only; that code holds no references.
- **Budgets**: checks the runner inserts into the code at load, so they hold in compiled code too. A loop is charged
  once at its entry from its bounds, a check per pass only where its bounds aren't known; a built-in whose cost is set
  by its argument is charged by its size.
- **Failure and memory**: each install gets its own instance, the unit of memory accounting and of failure.
- **Speed**: as fast as the runtime allows.
- **Threads**: a part can be placed on its own thread or worker; calls between threads pass immutable values by
  sharing and byte buffers by transfer.

Everything runs native first with a wasm fallback, on every platform including mobile.

## Libraries

User content like any other library, used by whatever program needs it.

### Grant

Mints narrowed references from the ones it was handed. What an install needs comes from its manifest; each need says
whether its part runs without it, and why, in its own words, shown apart from grant's text. A refused optional need
arrives as absent; a refused required one refuses the launch, naming it. An install whose needs the person's rules
already allow runs without asking. Otherwise grant asks, offering to install, or to install and allow every package
with these needs from now on; the second shows that rule's conditions, editable. The person can always review and
approve by hand instead, and narrow any need. Nothing is granted without the person's answer or a rule the person
made; no preset or rule ships, and rules are written only from grant's own screens. The text saying what a grant
allows is generated by the part that mints the reference. The review, revoking and secret entry are drawn where no
other part's display reaches (the page's modal, a terminal for a command-line program). An admin's own grant is the
ceiling for the users they admin.

### Storage

Several libraries, each general and usable alone by any program, each written in Rust with a C ABI and a wasm build,
each with memory bounded by constants. A program composes the ones it wants.

- **Log**: appends opaque records in group commits, gives each a permanent position, recovers from crashes and torn
  writes, and reclaims space; one write path serves every batch size.
- **Sorted keyspace**: entries whose values can be folded on read (counts, maxima, maps).
- **Checked blocks**: checksums every block written through it and verifies it on read, over any block storage.
- **Scrub**: walks checked storage in the background and reports damage.
- **Backup**: copies the pages that changed since the last backup, and restores only damaged ones.
- **Lock**: one process at a time opens a given store.
- **Encryption at rest**: over any file or block storage, when the user turns it on.

### Store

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
- **Queries** are conditions (below) the store answers from its indexes, paged by a cursor; large work runs in
  bounded steps, every intermediate state valid, blocking no other writes.
- **Watches** report, from a position on, every change to what they watch, from any cause; a tracked read returns the
  ranges it read. There is no event bus.
- **Holds** (a thing outside the store, such as a blob or a provider's uploaded file) live while a kept value names
  them or a lease lasts.
- Every reference to the store has a scope: nodes, components, entities, rights. An id outside it reaches nothing.

### Conditions

One condition language (`has`, `is`, `=`, comparisons, `in`, `to`, `words`, `all`, `any`, `not`, and operators a
library defines and checks itself), evaluated over any values; the store answers it from indexes, anything else by
matching.

### Blobs

Bytes stored once by content hash, fetched by hash; imported files never written back.

### Latest

Keys holding only their last value: caches, progress, a job's record. Changes are change functions on the current
value; a value can expire or be evictable. One on the server, one per page device. No setting is kept in it.

### Users

A user is the principal everything is owned by and charged to, with credentials checked by methods handed in. What
users share is shared by scope; quotas are charged per reference; deleting a user drops what is theirs. Nothing
assumes a single user or tab: what two users' scopes both include, both see live. A device is a random UUID; a
session is what one tab shows and states, server state, independent per tab, reused per device, and it follows its
tab when another tab or device takes it over.

### Net, files, clock and the rest

Each narrows what the starter holds. Net: narrowed to addresses by a test, pinned against DNS rebinding; a secret is
put through it, inserted for its hosts, scrubbed from replies, never read back. Others as a composition needs them:
files, a tick clock with deadlines, starting programs, running a model, a headless browser, datagrams, a command
line's arguments and streams; in a browser, a graphics surface, timestamped input, audio, low-latency peer messages,
picked files, notifications. Tools and scripts run on the server; only what needs the browser runs there.

### Wire

Separate libraries, composed into what a program serves.

- **HTTP from code**: a library's operations (exports a person's or a program's action invokes) as a
  resource-oriented HTTP API derived from its code; a command line, a script or another part holding a reference
  calls the same exports directly. One route per operation, never a combined dispatch; two on one path refused; a
  route the session holds no reference to answers 404. Requests carry what the person did and the state it was done
  on, never state or values the server computes; a stale precondition answers 409 or 412, invalid input 422, a
  creation 201 with `Location`. ETags are content ids or positions; `/content/{id}` is immutable. Identity is always
  an id, never display text. One request per action; the answer is the result, then each of this session's views the
  commit changed, as tracked reads.
- **Pushes**: one stream per tab, resumed from the position it last received, the only sender to a session, so
  nothing reaches a tab twice.
- **Sent once**: a value is a tree whose subtrees have content ids; what each device holds is tracked; a subtree the
  device holds is sent as its id; anything missing is fetchable by id. Large answers stream.
- **Encoding**: compact, binary and schema-driven, compressed with one context per stream; built for 2G over VPN with
  heavy loss as well as localhost.

### In a browser

Separate libraries; a program in a browser composes the ones it needs.

- **Runner**: page parts run in a worker inside an opaque-origin frame that can't reach the network, in a realm locked
  down once (SES's `lockdown()`), so calls between parts are direct calls. Parts are compiled at install so that every
  free name is on the allow-list and their built-ins and references arrive as parameters, computed keys guarded. Wasm
  runs with fuel.
- **Display**: parts draw through it, never the DOM. interact's widgets are its vocabulary, as they are; a gap is fixed
  in interact. One rich-text constructor takes HTML or markdown and sanitizes it; any other element takes plain text; a
  framed area, in its own opaque origin with no network, holds only what needs a DOM library not adapted to it.
- **Cache**: values by content id in IndexedDB, weighed by use, no arbitrary size; copies kept deliberately to read
  ahead over slow links.
- **Pending actions**: a person's own action shows at once as pending and is visibly confirmed or undone by the
  answer; offline, cached views are shown as not current and actions are held and sent in order on reconnect, each
  with its precondition. The page is never an authority.

## The app

The app is an everything app: one app for everything a person keeps and does, so they never think about which app
they're in. It is a composition like any other program, of the same libraries any program can use. The person changes
it by replacing or wrapping any piece of it, at any depth, with code they write or install. A library names the
libraries it depends on by hash. Every removable feature installs from a catalogue of libraries.

## Why this meets the criteria

- **Zero core**: no part is privileged; runners, reference boundaries, grant, the store and the starter are
  replaceable like the app's own parts; every set is open.
- **Fully general**: any program is a composition: the app; a headless service with no page parts; a game of a
  runner, a tick clock, a graphics surface, input and audio, deterministic through what it holds.
- **Modular, DIP**: each part depends on interfaces it defines; a dependency between parts is a reference.
- **Zero tech debt**: one write path, one query language, one history mechanism, one sender per session, one way to
  draw; no existing code carried over unless it meets these rules.

## Build order

A library is built after the interfaces it needs exist. It is done when it meets its requirements in real use and at
the scale above; old code is deleted once nothing uses it.

## Not settled by the requirements

- How a native part is isolated where the OS offers no sandbox (the review saying it holds what its process holds is
  the fallback).
- What keeps the store nodes of every tab and device ever seen from piling up.
- How several changes to the same piece are ordered, and how the
  result is shown and explained.
