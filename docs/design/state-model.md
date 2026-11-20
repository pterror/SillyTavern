# State model

The model the app is being rebuilt on. Agreed with the owner in parts (marked decided); none of it is built. Settings,
which this model carries, are in `settings.md`.

## The model

The core has two primitives: sandboxed execution and capability references. The host (the server, a page) provides
modules: a version store, latest, net, clock, disk, holds, accounts, grant, files and heavy native work. Everything
else is content built from those: chats and messages, the turn, the prompt, lorebooks, conditions, backend adapters and
every extension. An extension and a built-in feature are the same kind of module with the same powers. Neither the
core nor the host modules know any roleplay word.

Decided: modules are Lua, run by LuaJIT on the server and compiled to JavaScript on the page; pure-computation
libraries (regex, Unicode, tokenizers, zip, PDF) are wasm. The app is a thin client: the server owns domain logic and
derived data, and a page caches and renders.

## Core primitive: sandboxed execution

`sandbox:load(source, runtime, refs) -> exports` runs a module in the named runtime holding nothing but `refs`; its
exports are references. Runtimes are pluggable per host: `lua`, `wasm`, and `js` (a worker in an opaque-origin frame on
a page; QuickJS on the server).

- A sandbox runs tasks. A task waits only for a call through a reference or for a promise, and tasks interleave only
  at waits, so between two waits a task sees nothing change but what it does. Parallel work is several sandboxes.
- `task.spawn`, `join`, `cancel` and `task.promise`. Cancelling a task cancels what it spawned; work meant to outlast a
  turn is spawned by a task that lasts (a jobs module's).
- A budget is a reference; when it runs out or is revoked, the tasks on it stop at their next check.
- Operations run in a deterministic mode with no task, no promise and no reference but read, so they replay.

## Core primitive: capability references

A reference is an unforgeable handle to a module's export or a host module, and holding one is the only authority
there is. At start the host runs one module, the root, holding every host module.

- A call is a message; calls through one reference arrive in order. A call raises "gone" when the far end goes away
  and "cancelled" when the calling task is cancelled.
- Values are nil, booleans, numbers, byte strings, tables and references; a function in a table that crosses becomes a
  reference.
- There is no list of capabilities and no lookup by name: a directory is a module that hands out references.
  Revoking, narrowing and logging are forwarders (content).

## The version store (host)

Nodes form a graph (a node may have several parents: a merge). Entities have named components; a change applies an
operation, a pure function a module exports (`(old, arg, read) -> new`), to a component or one field of it. The store
keeps each change's result, re-runs later changes after a revert, and returns every side's value where merged
branches disagree until a change settles it.

```
store:node(parents) -> node             store:entity(node) -> e
store:get(node, e, c, field?)           store:components(node, e)
store:query(node, q, how)               store:match(q, list)
store:apply(node, changes)  -- all or none
store:revert(node, id)                  store:drop(node)
store:children(node, after, limit)      store:parents(node)
store:watch(node, what, since, sink)    store:declare(node, schema)
store:narrow{ nodes, components, entities, mode } -> a narrower store reference
```

- A reference has a scope: nodes and their descendants, component names, an optional condition on entities, and
  rights (read, write, drop). Ids are only names, resolved within the scope; a guessed or stored id reaches nothing.
- Operations can't do I/O. Values are JSON or a blob by hash (`{ "$blob": hash }`).
- A chat is a node, a message is a child node, a swipe is a sibling. A value changed at a message holds at that node
  and under it only, so swipes, branches and undo come from the store for every module alike.

### Entities, components, relations (decided)

What modules see of the store is entities, components and relations with optional schemas, not raw keys and not SQL;
the ordered key-value storage underneath stays. A key and its value are one entity with one free-form component.

- A component's name says whose it is: a shared format's (`card`, `chat.message`, `lore.entry`, `settings`, `tags`,
  `relations`, `pkg`) or an install's own name and names under it.
- A relation is a component, or a field of one, holding entity ids in order; a schema says which fields hold ids.
- Messages refer to their speaker's entity; a rename renames it everywhere and is itself a change in history.
  Upstream's imported messages keep the name upstream stored until something names an entity.

### Queries (decided)

A query is a condition in `cond` data form, with the store's operators: `has`, `is`, `=`, comparisons, `in`, `to` (a
relation holds an id), `words` (text search), and `all` / `any` / `not`. An operator a module defines is checked by
that module over what the store's part found, so one condition can be partly index and partly code. Lore activation,
view filters, the character list, tags, saved views, extension scope and settings rules are all this one kind of
condition on the same indexes.

### Indexes (decided)

A schema declares indexes on its component's fields (ordered, composite, relation, text, computed); the store keeps
them, and a write costs only the indexes declared on what it changes. A query can't ask for an index; a query no
index covers reads a budget of rows per page and returns a cursor.

Under branching: the base node's index is kept in place; below it, each change of an indexed field is a row keyed by
its chat (or account), and a read at a node filters those rows by ancestry. No cost per branch, no write amplification;
a read pays for its own chat's other branches in its range. A schema version that adds an index comes into force after
the store builds it in one pass.

### Schemas (decided)

Schemas are content and optional; a component without one is any table. Stored data is never rewritten for a schema:
a value keeps the shape it was written in, and the schema's `reads` function gives readers the current shape. The only
migration is importing upstream's data. One schema version per component name is in force on every branch.

### Watching

`store:watch` pushes, in commit order, every change to what it watches at a node from any cause: a write above it, a
revert and its replay, a merge, another module or device. A query watch says which entities entered, left or changed.
A reconnect resumes from a cursor, or gets a snapshot past the log's window. There is no event bus: being told about a
change is a watch on the store or latest.

## Latest (host)

Keys holding only their last value, no history: caches, sessions, progress, drafts, and a job's record. Changes are
operations on the current value; a change can expire or be evictable. The server has one; each page has its device's
own, which never leaves the device. No setting is kept in latest.

## Content over the host modules

- **Secrets**: kept under latest by one module that exports `put` but no read. A module gets a `net` that inserts the
  secret into requests to the hosts it was stored for and scrubs it from replies.
- **Derived data**: values that are functions of an input, kept in latest by kind and input hash, in four states
  (none, pending with its job, done, failed). Nothing stored is partial.
- **Jobs**: work that survives restarts, recorded in latest before it runs and removed with its result; retried,
  cancellable, at least once.
- **Waiting and streams**: "all", "first", "within" and streamed replies are content over tasks. The person's stop
  cancels the turn's task, and with it the request.

## Lifetime outside the store (host)

A blob or a hold (a thing outside the store, such as a provider's uploaded file) lives while a kept change result or a
current latest value names it, or while its lease lasts. With neither, a blob is deleted and a hold goes on its kind's
durable release list. Quotas are charged per reference (`accounts`), so a module's quota is part of what it was handed.

## Capabilities and grants (host)

- `grant` mints narrowed references (a net for given hosts, a folder, a picked file) from prompts the host draws where
  no module's display reaches. Decided: the host's own screens (prompts, grants with revoke, secret entry) are a
  host-drawn modal over everything.
- A module's manifest lists its needs, each with whether it runs without it and why, in its own words. Installing shows
  one review of every need; nothing is granted without the person's answer. Decisions are kept by package hash, so an
  update asks only about new or widened needs.
- Presets (named bundles of answers) and first-match rules over manifests are written only from grant's own screens.
  No preset ships.
- The text saying what a grant allows comes from the host module that mints it; a module's own words are shown apart.
- `net:only(test)` narrows a net by the resolved address, pinned against DNS rebinding.
- An admin's ceiling is what that person's grant holds: a grant above it can't be minted.
- Switching a provider mid-session is a forwarder whose target can change. Decided: a connection is which adapter
  module holds which key.

## Extensions (decided: option D)

What the person installs applies to every chat; a card can bring its own. Hooks are not in the core.

- The composition is data. The root's wiring is one graph the root interprets: which modules exist, what each is
  handed, how a card's turn is composed, and how the app's UI slots are filled.
- A card ships its piece of the graph. An extension is a transform of the graph that can insert, wrap, replace or
  remove any node and add edges. A transform matches nodes by what they are (kind, package, what they hold), not only
  by names.
- No node is the app's alone ("zero core"): the app's piece is content like a card's. A reference enters a graph only
  as a need node, which grant answers for that node's install. An edge to another install's node is a dependency,
  reviewed by the need nodes behind it.
- Custom code is an opaque node reached through the references it holds. Changing what it decides inside takes
  replacing the node or patching its source (the owner: a non-issue).
- Order: every transform, a card's or the person's, declares "after" and "before" as conditions over other
  transforms, in one constraint graph. The person's first-match rules add to or replace any transform's constraints.
  No ordering rule ships. A cycle refuses the composition and names each constraint and who made it; a tie goes by
  name and the explanation lists it. The person's rules win because only the person's install holds the references
  that write them.
- Scope: a transform declares where it runs as a condition, tested against where the chat is composed. The person's
  rules widen, narrow or switch it off at any level of the cascade. These rules are the setting `compose`.
- The capability review falls out of the edges a transform adds. The final composition can always be shown and
  explained, including which rule decided each transform.
- A composition is kept by the card and the list of transforms that run, not per card; a changed rule recomposes open
  chats through watches on settings.
- Upstream extensions aren't supported; each of upstream's hook points lands as an insert or wrap at the step that
  holds what it was about, and a broadcast event becomes the action that caused it or a watch.

## Modules and packages

- A module is the unit of capabilities and of on/off; a package is the unit of distribution (one download, one
  version) and holds one or more modules. Two things are one module when they always change together.
- Classic extensions are removed (`3c14df094`); a feature from one comes back only as a module. Vectors and the data
  bank, summarize, gallery, expressions, image generation, captioning, TTS and translate are to be installed from a
  catalogue of official modules, not shipped in every install.
- A card's lorebooks: an embedded one stays embedded ("also ideally embedded lorebook (if present) should also stay as
  standalone embedded", owner, 2026-09-12); linked ones are separate ("objectively linked lbs should be separate
  otherwise they wouldn't be fucking linked", 2026-09-13).
- Editors are modules that write data that libraries read; there is no language in the core.
- Kept honest by: the core's tests use toy modules, not the roleplay ones; CI starts the app with each module removed
  in turn and checks the rest works. A feature that can't be removed, or needs a special case in the core, is a
  missing extension point.
- Pasting a link, dropping a file and "Import" are one lookup: whichever module handles that input.

## Accounts (decided)

Accounts share one store. Each account is a node under a shared base node; content shared between accounts (a card
imported by two people, a common library) sits above the account nodes, copy-on-write. Privacy is the capability
scopes; quotas are charged per reference; deleting an account drops its nodes; a multiplayer chat is a node two
accounts' scopes include. Indexes sit at the base node with each account's changes as rows. Blobs are stored once by
content hash, pinned and charged per account.

Accounts are a redesign after the state model, not a port. An account is an identity (login, password, sessions
renewed by any request and expiring after inactivity, no page timer), a home node, the scopes its capabilities get,
and its quotas. An admin is the ceiling on what an account can be granted. Settings snapshots become settings history.
An admin's edits to another user reach that user's open tabs at once.

## Store integrity (decided requirements)

A checksum on every page or record, verified on read; copy-on-write and append-style writes; a write-ahead log with
checksums, a torn write rolled back on open; background scrubbing; page-level backups, so only damaged pages are
restored. The engine has the first three (`engine/CONTRACT.md`); it has no scrubbing, no backups and no blob store.

## Open questions

- How a page operation reaches a module's export. Decided rule: one HTTP endpoint per operation, never a combined
  dispatch; the earlier draft's single `page:on(action)` handler and the `message.actions` slot's `{ type = "run" }`
  action broke it and are dropped.
- Whether an action's answer and a watch may both deliver a change to the same tab. Decided rule: nothing is sent
  twice; the earlier draft relied on cursors to drop duplicates.
- Which UI slots exist and where each is drawn, and whether the person reviews the app's own piece at first start.
  Decided of the display: ordinary module UI uses an allowlisted display API, and a module gets a framed area only when
  it needs a DOM library not adapted to it; the display has one rich-text constructor that takes HTML or markdown and
  sanitizes it in the host ("should be its own constructor or something no?", owner), and every other element takes
  plain text.
- What keeps the store nodes of every tab and device ever seen from piling up.
- What a multiplayer chat sees: as a child of the base node, it doesn't see either account's edits of shared content.
- How content moves between an account and the base node, and who is charged for the base node's bytes.
- Where accounts' identity data lives, and how an account is created, removed, moved or merged.
- Whether secrets must also be encrypted on disk.
- Whether the site downloaders (`src/endpoints/content-manager.js`) become input-handling modules or an interface of
  their own ("idk if there should be an 'import source' interface", owner, 2026-10-27).
- Which sites the app contacts, and when. The rule proposed for it was answered "sounds arbitrary", "defer vs
  disable?" and "why" (owner, 2026-10-27).
- Whether grant's review may offer less than a need asks, and whether risk texts have tiers.
