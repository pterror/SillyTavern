# Evidence for PLAN.md

What PLAN.md is derived from: the requirements with their sources, the analysis of existing code, the owner's
answers of 2026-11-21, and how every feature and extension maps onto the core. Nothing in the repo was changed.
Evidence read: `docs/design/*.md`, `docs/backlog.md`,
`packages/README.md`, `engine/CONTRACT.md`, the 4,565-line state-model draft and `modules.md` that `56e262089` cut,
the decision log `72bf71e9d` dropped, the code of `engine/`, `src/`, `packages/`, interact's `master` branch, upstream
`staging` @ `0a85854ee` with the 14 built-in extensions at `3c14df094^`, the installed third-party extensions,
SillyTavern-CharacterLibrary, and the conversation text (owner and assistant prose only, no tool output) of the 12
Claude sessions and the project's main Codex sessions, 2026-09-07 to 2026-11-20.

Marks used throughout:
- **D**: decided by the owner (a quote or an explicit agreement exists).
- **P**: decided in PLAN.md from the criteria and the D items (the owner's 11-21 answers: anything the criteria and the
  stated requirements settle is the plan's to decide).
- **O**: was open in the first plan; each is resolved in §3.

Session prefixes in citations: `37a7`, `02e0`, `2206`, `51486`, `64e3`, `9bc6`, `ea53`, `6a1b`, `c774` are Claude
sessions; `cx-…` are Codex sessions.

---

## 1. Requirements

### 1.0 The roots

What everything below must follow from. The owner's words, 2026-09-30 (`2206`):

- **A. Meaning, not words.** "crescent v2's purely semantic architecture"; "words are an intent bottleneck by merit of
  being ambiguous". What is stored and composed is meaning, with identity by id, never by name or text.
- **B. Zero core; everything is composable**, with the open-sets rule ("missing the open sets rule no?"): nothing is
  privileged, every part replaceable, no set closed. "App nodes zero core" (`6a1b` 11-14).
- **C. No free decisions**: "semantic edits are O(1) decisions", "O(1) in the number of 'decisions'". Every choice the
  system makes for the person is either derived or the person's, and one intended change is one edit.
- **D. A surface with infinite bandwidth for intent, which each user builds**: "each user building their own makes the
  theoretical ceiling arbitrarily high". The aim is "to allow users to build any app trivially".

And the bar the result is judged by: R1.

The numbered items below are not requirements. They are evidence: what the owner said, often in reaction to one
piece of code, and a reactive response is not the owner's intent. The requirements are the roots and the bar;
each item either follows from them, and holds because of that, or is a reading of intent to check against them, never
binding on its own quote ("many axioms = wrong"):

| Follows from | Items |
|---|---|
| A (meaning, identity by id) | R4, R8, R19–R24, R28, R45, R51, R52 |
| B (zero core, composable, open sets) | R6, R12, R13, R14, R16, R17, R30, R43, R46, R50, R53, R54 |
| C (no free decisions) | R33, R35 |
| D (intent bandwidth) | R42 |
| R1's bar (modular, DIP, general, no debt, extensible) | R3, R5, R7, R11, R25, R26, R27, R31, R37 |
| Not derived: readings of intent to check against the roots | R2, R9, R10, R15, R18, R29, R32, R34, R36, R38–R41, R44, R47, R48, R49 |

These are what the core must satisfy. They are derived from the owner's statements; where the docs say something
different, the owner's answer or the plan's derivation is in §3.

### 1.1 The bar

- **R1 (D)** "modular, DIP, fully general, zero tech debt, infinitely extensible … then it's not good enough"; "you are
  expressly forbidden to build the wrong architecture. i don't care if it's 'easier' or 'quicker'" (`6a1b` 11-20T15:54–55).
- **R2 (D)** Core first, complete and tested on its own, before any feature; then features rebuilt one at a time, chat
  first, each deleting its old code (`6a1b` 11-20T15:55, agreed). Rebuilding the architecture is wanted; porting old UX
  one to one is not (11-08T19:46 "laundering garbage ux").
- **R3 (D)** No workarounds, no bandaids, no post-hoc fixes; fix the class, not the instance (`37a7` 09-13T05:44,
  `ea53` 10-23T15:31, 10-29T05:00). Bad states impossible by construction, not guarded (`2206` 09-16T09:10, 09-22T16:09).
- **R4 (D)** One source of truth for every fact; derived data is "performant ssot", never a lazy optional cache, never
  partial, written by the one function that also keeps it right (`2206` 09-19T13:14, 09-20T06:56, 09-22T16:33;
  `6a1b` 11-07T03:42).
- **R5 (D)** One mechanism per job; one code path per operation, not shared helpers under two paths (`02e0`
  09-16T02:40). No duplicated write path (bulk loaders: "sloppy architecture", `6a1b` 11-07T11:19). One implementation
  at every batch size (`64e3` 10-17T19:13–19:39).
- **R6 (D)** Modules own their abstractions and are wired by hand; no resolver, registry or container; "if you have to
  build support for every feature in then it's wrong" (`6a1b` 11-07T17:51, 11-08T01:38–39).
- **R7 (D)** Dependencies point one way; no import cycles, no lazy-construction tricks (`2206` 09-20T05:44, 09-21T09:52).
- **R8 (D)** Strict typing; one schema source of truth with types derived from it (`cx` 11-18T06-12; `6a1b` 11-03T11:03).
- **R9 (D)** Tests: few and meaningful, logic tested without a browser, suite under a minute ideally under 15 s; the
  core's tests use toy modules; CI starts the app with each module removed in turn (state-model; `6a1b` 11-06, 11-08T18:07;
  `2206` 09-25T19:56). Tests simulating packet loss, slow links and high latency (`ea53` 10-29T05:26). Performance is
  reasoned in advance, not discovered by measuring (`2206` 10-12T08:04, `6a1b` 11-06T14:55).
- **R10 (D)** Migrations: only from upstream's data; our own format changes are hard cutovers while there are no users
  (install doc; `ea53` 10-29T08:07). A conversion runs once and is deleted; no lazy migration, no dual-format reads
  (`37a7` 09-13T06:54, `02e0` 09-16T02:07).
- **R11 (D)** No arbitrary limits or thresholds; bounds come from mechanism (`2206` 09-28T14:36, 10-11T07:41; `6a1b`
  11-14T01:39). Logging short and structured; an ordinary action logs nothing (backlog).

### 1.2 What the core is

- **R12 (D)** Two core primitives: sandboxed execution and capability references. Host modules: version store, latest,
  net, clock, disk (blobs), holds, accounts, grant, files, heavy native work. Everything else is content (state-model).
- **R13 (D)** The core and the host modules know no roleplay word: nothing of chats, characters, greetings, cards,
  lore, prompts, backends. "zero core": no node of the composition is the app's alone; the app's own piece is content
  like a card's (state-model; `2206` 09-30T05:54–58 with the open-sets rule: no set is closed).
- **R14 (D)** An extension and a built-in feature are the same kind of module with the same powers. A feature that
  can't be removed, or needs a special case in the core, is a missing extension point (state-model).
- **R15 (D)** Modules are Lua: LuaJIT on the server, compiled to JavaScript on the page, because sandboxing UI
  extensions in JS isn't feasible; the page's Lua "shouldn't be >2x slower than luajit" (owner, in this project's
  interact-design artifact notes; an earlier version of this file wrongly said no owner message stated it). Pure
  computation libraries are wasm; runtimes pluggable (`lua`, `wasm`, `js`). Scripts fit in card JSON as text (`2206`
  10-12T00:45). No language in the core ("what fucking core", `6a1b` 11-14T03:25). Anything may run on the page
  (owner, 11-21). The interact-design research found no maintained Lua-to-JS compiler (lua2js, lua-in-js, luatojs are
  stale or archived) and LuaJIT can't be ported (hand-written assembly interpreter); the page's existing options are
  Lua VMs (Wasmoon 5.4 in wasm, Fengari 5.3 in JS), which differ from LuaJIT's 5.1 semantics. That search missed the
  owner's own `lib/lua2ts` in crescent (master, about 1,855 lines): it compiles a typed subset of Lua to TypeScript,
  with hardening against JavaScript hazard names and guarded computed keys. It is prior art and test material for
  build-order item 4, not full LuaJIT semantics.
- **R16 (D)** Composition is data (option D): one graph the root interprets; extensions are transforms (insert, wrap,
  replace, remove, add edges) matched by what nodes are; order by declared after/before constraints, person's rules
  win, cycles refused with an explanation, ties by name; scope a condition, overridable along the cascade (setting
  `compose`); the final composition always explainable. No hooks in the core (state-model; `6a1b` 11-14T11:52, 12:20).
- **R17 (D)** Capabilities: holding a reference is the only authority; no lookup by name; revoking, narrowing,
  logging are forwarders. Grants minted by `grant` from host-drawn prompts; manifests list needs; decisions kept by
  package hash; no preset ships; admin is a ceiling (state-model).
- **R18 (D)** Tasks: a task waits only on a call through a reference or a promise; cancelling cancels what it
  spawned; budgets are references; operations run deterministic (read only, no task) so they replay (state-model).

### 1.3 The store

- **R19 (D)** Version store: nodes form a graph with merges; entities with named components; a change applies a pure
  operation `(old, arg, read) -> new` to a component or a field; the store keeps results, re-runs later changes after a
  revert, returns every side where merged branches disagree (state-model).
- **R20 (D)** References have scopes (nodes and descendants, components, an entity condition, rights); ids resolve only
  within scope; a guessed id reaches nothing (state-model).
- **R21 (D)** Queries are one condition language (`has`, `is`, `=`, comparisons, `in`, `to`, `words`, `all/any/not`,
  plus module-defined operators checked by that module); lore activation, view filters, the character list, tags,
  saved views, extension scope and settings rules are all this one condition (state-model; `6a1b` 11-11T11:33).
- **R22 (D)** Indexes declared by schemas (ordered, composite, relation, text, computed); a write costs only the
  indexes on what it changes; under branching, the base index in place plus per-chat (per-account) rows filtered by
  ancestry; a new index comes into force after one build pass ("idc i guess"). A query no index covers reads a budget of
  rows per page and returns a cursor (state-model).
- **R23 (D)** Schemas are content and optional; stored data is never rewritten for a schema; `reads` gives the current
  shape (state-model).
- **R24 (D)** Watch pushes in commit order every change to what it watches from any cause; query watches report
  entered/left/changed; no event bus (state-model, README; `cx` 11-18T18-52).
- **R25 (D)** Scale: 380k+ cards now, 10b as the target; "if it doesn't scale infinitely then it is wrong"; nothing
  costs per item, per row or per boot; memory bounded independent of corpus size; no CPU at idle; the scale target must
  not slow small libraries (`2206` 09-24T05:11–18, 10-13T00:01; `51486` 09-11T15:05; `2206` 09-16T17:27).
- **R26 (D)** Storage yardstick: "ssot + minimum asymptotic latency + minimum asymptotic writes + minimum asymptotic disk
  space"; no write amplification; never write whole pages for small changes (`2206` 10-02T16:20, 10-03T06:33).
  The engine is our own: RocksDB was measured against it on 11-07 and failed both conditions (slower on several
  uses, 16x vs 23x write amplification); the 23x is mostly the search index layout, which must be redesigned
  (`6a1b` 11-07, dialogue).
- **R27 (D)** Integrity: checksums on every page/record verified on read, copy-on-write and append writes, WAL with
  checksums, torn writes rolled back, background scrubbing, page-level backups (state-model). A lock against two
  processes opening the store (`6a1b` 11-07T12:24).
- **R28 (D)** Blobs stored once by content hash (for images, the hash of the image data, not the file); imported files
  never written back; lifetimes by what names them or a lease (state-model; `2206` 09-22T10:21, 09-23T13:49).
- **R29 (D)** Latest: keys with only their last value; changes are operations; expiry or eviction; one on the server,
  one per page device; no setting kept in latest (state-model).
- **R30 (D)** Users share one store; privacy is capability scope; quotas per reference; deleting a user drops what is
  theirs (state-model). The primitive is the user, not an "account"; the state model's "base node" is dropped (owner,
  11-21: drop it unless it can be defined plainly and justified — blobs by hash already store shared bytes once).
- **R31 (D)** Large changes run incrementally in bounded steps, every intermediate state valid; nothing blocks other
  writes ("why the fuck merge in one step", `6a1b` 11-08T12:28). Dropping state the user kept is never good practice
  (11-08T06:59).
- **R32 (D)** Order without fractional positions; a counted structure with rank and select (ordered-lists).
- **R33 (D)** History for everything editable, one change mechanism for all of it; no autosave, no working copies
  (`64e3` 10-17T03:35, 04:56). Every settings level keeps history the same way (settings; `6a1b` 11-14T13:11).

### 1.4 Server, page and the wire

- **R34 (D)** Thin client: the server owns domain logic and derived data; the page caches and renders and never
  computes what the server owns (brief; state-model; `2206` 09-23T14:17, 09-27T01:10).
- **R35 (D)** The page sends what the user did, never state, never values for the server to compute, never "save"
  (`37a7` 09-13T05:20, `2206` 09-16T18:55, `6a1b` 11-20T14:05). It carries the node the user acted on (`02e0`
  09-15T01:02).
- **R36 (D)** One HTTP endpoint per operation, never a combined dispatch; "there is zero reason, ever, to combine
  endpoints" (`cx` 11-19T15:30). An operation is a user action, not a bundle of reads the page chooses (`2206`
  09-21T09:34). One round trip may carry what a use needs ("i dont understand how that's an issue", `6a1b` 11-20T14:26);
  what goes in is "whatever. the fuck. matters" (14:27). Every request beyond one per action is explicitly carved out
  (`2206` 09-16T18:04).
- **R37 (D)** Nothing is sent twice (`6a1b` 11-20T14:36). Anything the page lacks can be fetched by id; the server
  tracks what each session holds (agreed 14:50). Answers carry only what changed, never whole lists (`cx` 11-17,
  11-19); a long view sends each part once and adds to it; static UI text never rides in answers.
- **R38 (D)** Reconnects resume from the store's commit-log position; per-item revisions are not mandated (`6a1b`
  11-20T14:12–15).
- **R39 (D)** The page keeps copies deliberately to save data and read ahead for 200 ms+ latency (`6a1b` 11-20T13:27,
  14:11); IndexedDB space is limited and weighed by use (`2206` 09-26T23:47); no arbitrary cache size ("8mb is stupid",
  `6a1b` 11-03T04:27).
- **R40 (D)** Bad links: 2G over VPN with heavy packet loss as well as localhost; a compact, possibly binary stream;
  stream large answers rather than page them (`02e0` 09-15T15:01; `2206` 10-11T07:43; `ea53` 10-29T04:25).
- **R41 (D)** What a tab shows is server state (its session); tabs are independent; no client-side authority, no
  host-to-host sync ("thin client is not a host", 11-21); a tab's statements follow its
  session when another tab takes it over, even on another device (README, settings; the draft's "settled by the tab
  sessions design"). Devices are a random UUID; sessions per device, several per device (settings; `2206` 10-03T08:24).
- **R42 (D)** Optimistic updates for a person's own edits, visibly undone when refused (README; `37a7` 09-13T04:46).
- **R43 (D)** Collaboration architecturally supported; multiplayer chats with a mutex as a fine compromise; nothing
  assumes a single user or tab (`2206` 09-29T05:09–11; `6a1b` 11-11T11:33).
- **R44 (D)** Tools and scripts run on the server; only what needs the browser runs there (`02e0` 09-15T03:46; `2206`
  09-29T05:16 "FORCED by clients being fucking thin").
- **R45 (D)** Identity is never display text; ids from the store, content ids from content (`6a1b` 11-20T14:44
  agreed); labels free (`2206` 10-11T12:58).
- **R46 (D)** Module UI goes through an allowlisted display API; a framed area only for a module needing a DOM
  library not adapted to it; one rich-text constructor that sanitizes in the host; every other element plain text; the
  host's own screens (prompts, grants with revoke, secret entry) are a host-drawn modal over everything (state-model).
- **R47 (D)** The widget layer is interact (`master`), as it is; gaps in it are fixed in interact, never as an app
  feature (brief; worldbuilding; `6a1b` 11-20T16:17).
- **R48 (D)** Secrets: one module exports `put` and no read; a module gets a `net` that inserts the secret for the hosts
  it was stored for and scrubs replies (state-model).
- **R49 (D)** All platforms including mobile; one-click install; native first with wasm fallback (install doc;
  `2206` 10-03T09:04).

### 1.5 What the core must be able to express (from the features)

- **R50 (D)** Everything the app does today and every extension (upstream built-ins, installed third-party,
  CharacterLibrary minus the owner's custom protocol) must be expressible (brief; `6a1b` 11-14T03:31: "the model should
  be complete without being poisoned"). Tool calls and "code that does custom extraction of stuff" (03:34).
- **R51 (D)** Arbitrary state on the message tree, any mechanic (time, meters, items, rng, levels) with "a continuous
  level of strictness all opt in"; the prompt built from state; rollback even of global things; dependents decided by a
  rule or the person (`2206` 10-02T14:17–14:31). Time and space modelled, schedules as rules over state (backlog).
- **R52 (D)** Branch-local everything: a value set at a message holds under it on that branch (state-model; per-branch
  lore `ea53` 10-16).
- **R53 (D)** Not chat-centric, not LLM-centric: "the conversational model is objectively wrong"; the product is for
  "everything" (`6a1b` 11-06T14:53; `2206` 10-02T14:30).
- **R54 (D)** Every removable feature (vectors, Data Bank, summarize, gallery, expressions, image gen, captioning,
  TTS, translate) installable from a catalogue of official modules (state-model).

---

## 2. Existing code

### 2.1 Rust engine (`engine/`)

| Code | Verdict | Why |
|---|---|---|
| `src/keyspace/*`, `exec.rs`, `pool.rs`, `cache.rs` | **Reuse, with changes** | Domain-free; associative values fit counts and maps. Change: move varint helpers out of `log::format`; replace the 256-bit first-u64 prefix bitmap (`run.rs:21-31`, every prefix ≥255 shares a bit); add per-run filters, compression, space-bound trigger with a test (G9 violated: 35% dead runs). |
| `src/log/mod.rs` mechanism | **Reuse, with changes** | Group commit, crc32c, cleaning, replay are sound and fault-tested. Change: opaque records with a registered decoder; stable sequence numbers + position index (positions change under cleaning today, `CONTRACT.md:85`); verify the group checksum on point reads (`log/mod.rs:750-777`). |
| `src/log/format.rs` `KINDS`, `Space`, `HOLDER/HANG/KEYED` | **Must not be reused** | ~90 SillyTavern record kinds compiled into the log (`format.rs:265-1100`); makes "schemas are content" impossible and puts domain in the core. |
| `faults.rs`, `memory.rs`, `store/lock.rs`, simulation and model-test harness | **Reuse as is** | The quality bar the new store must keep (seeded simulation, fault injection at every I/O, model tests). |
| `store/derive.rs` (`View`/`Out` layering, per-commit memo) | **Reuse the layering only** | Derivers are found by kind-name string into a hand-written `match` (`derive.rs:818`, `kinds.rs:1381`); key prefixes hard-coded (`derive.rs:755`). The state model's operations and declared indexes replace compiled derivers. |
| `store/mod.rs` (`Store`) | **Must not be reused as is** | Commit pipeline mixed with domain reads, conversions and `Job::Derive` writes outside the log (replay can derive differently from commit). Only the commit/sync pipeline section can be extracted, after `Job::Derive` goes through the log. |
| `store/order.rs:14-607` | **Reuse, with changes** | The counted skip list (R32); generalise `List` to a caller-owned id; drop `:615-708` (chat openings, conversion step). |
| Depth jump pointers (`sessions.rs:1659-1745`) | **Reuse the algorithm** | O(log d) ancestry: what "filter rows by ancestry" (R22) needs. The rest of `sessions.rs` is chat-specific. |
| `search/*` | **Reuse BM25, tokenising, block maxima, pairs, with changes** | Cut imports of `store::carriers`/`kinds`/tags; generic scopes and filters; plug in as `words` under the condition planner; redesign the layout (5.5 GB live; 91% of one reply's 442 derived entries; the bulk of the 23x write amplification). |
| `history.rs`, `state.rs`, `chat*.rs`, `tips.rs`, `choices.rs`, `drafts.rs`, `prune.rs` | **Not core; reference for modules** | Linear per-field history, snapshot revert, chat-only O(depth × changes) state-at-message, unbounded recursion in `state::active` (`state.rs:512`). The version graph replaces them; their behaviour returns as content. |
| `library*`, `tags*`, `books*`, `book_stats`, `relations`, `references`, `world_*`, `greeting_index`, `names_offer`, `overview`, `sorts`, `carriers`, `searched`, `local_import`, `entry_*`, `stats`, `token_cache` | **Not core** | Domain. They specify what the chat, library, tags and worlds modules' schemas and indexes must give (counts per folder/tag, relation lists, names by fold, the top of a cell). |
| `bulk.rs` | **Must not be reused** | Duplicates the write path (R5) and reaches into other modules' internals. |
| `store_binding.rs` | **Must not be reused** | 73 napi items of SillyTavern reads; `chat_read_sync(op)`/`world_read(op)` dispatch on operation-name strings. Keep only the napi plumbing patterns (async tasks, deferred promises, BigInt). |
| `load.js`, `wasm.js`, `wasi-worker.js`, `platform.js`, `fetch.js` | **Reuse, with one change** | Build by source hash, native first, wasm fallback (R49). Narrow the WASI preopen from `/` to the data directory (`wasm.js:12-17`). |

How the store's operations relate to the engine's compiled derivers (Lua operations at commit vs Rust index
maintenance declared by schema) is decided in PLAN.md (Store: change functions are module code; indexes are declared and maintained by generic engine code).

### 2.2 Server (`src/`) and `packages/`

| Code | Verdict | Why |
|---|---|---|
| `packages/server-ui`, `protocol`, `page/client.ts` | **Must not be reused as core; ideas kept** | Combined dispatch (`/api/ui/action`, `/api/ui/read`, branching on `body.type`, `index.ts:286-417`); chat words in the core (`ChatOwner`, `followChat`, `chat.show`); a filesystem path as user identity; versions from a clock, not commit positions (`index.ts:149`); no holdings, so whole views are re-sent (alternatives' growing 40/160/640 windows); views don't declare reads, so `ui-wiring.js` and URL regexes map commits to views by hand; push rides the old characters SSE route with `*-changed` pings (pull after push); reconnect re-opens every view in full; looks handled in the generic client; per-tab state in area-local Maps, lost on restart. Kept as ideas: answers streamed in parts, own views first, other tabs after; newest-wins per view. |
| `packages/lint` | **Keep the rules** | declared-imports, no-cycle, no-module-state, no-html-strings, banned page globals (only the wire client talks to the server). Add: server-side no module state / no EventEmitter, no domain words in core packages, `indexedDB` only in the content cache. |
| `packages/areas/*` | **Not core** | Their `protocol.ts` schemas and `Ports` lists document what each feature needs; their identities by avatar filename and English refusal strings must not carry over. |
| `packages/occlusion` | **Not core** | The backlog says it models painting by intuition; ask the browser or remove. |
| Event emitters: per-store `events`, tags emitter, `savedViewsEvents`, `server-events.js` | **Must not be reused** | An event bus (R24). |
| `/api/characters/changes/stream`, URL-regex push hook (`server-startup.js:83-97`), commit-to-view mapping (`ui-wiring.js:593-637`) | **Must not be reused** | Pull after push; a component compensating for a missing contract. |
| `server-main.js`/`server-startup.js` assembly | **Must not be reused** | No DI, 34 fixed mounts, `globalThis.DATA_ROOT` in 14 files, a patched global `fetch`. |
| `user-stores.js`, `ui-wiring.js`, `request-session.js`, `session-presence.js`, `tab-views.js` | **Must not be reused** | Module-level Maps, domain conversion tables, imports of page code, sessions bound to chats and greetings, characters named by avatar filename. |
| `settings-cascade.js`, `settings-document.js`, `settings-model/` | **Must not be reused** | Two level vocabularies (`tab…default` vs `default, preset, user, group, character`), opened per request, reads secrets. The cascade returns as a content module over the store. |
| `endpoints/secrets.js` | **Must not be reused** | Values readable back to the page under config; R48 wants `put` only. |
| `users.js` (node-persist accounts) | **Must not be reused** | Accounts are a redesign (R30). |
| `macro-facts.js`; the page sending its tokenizer choice | **Must not be reused** | The page supplies facts the server owns (R34). |
| `src/prompt/` (section model, placement, budget, text/chat renderers) | **Port as content** | The decided prompt model; replace the import-time provider registry with modules handed in; inputs from references, not disk and store reads inside builders. |
| Backend request builders (`kobold-`, `novel-`, `textgen-`, `chat-completion-generation-data.js`), the compact stream encoder | **Port as content (adapters)** | Mostly pure; drop module-level `generationBuffers`/stop Maps for tasks and jobs; saving the reply leaves the stream (it is a step of the turn). |
| `world-info/activation.js`, `key-matching.js`, `timed-effects.js` | **Port as content** | Pure apart from injected counter and random; becomes the lore evaluators over world entries. |
| `chat-codec.js`, `message-scope.js`, `macro-substitution.js` | **Port as content** | Pure; replace the singleton `MacroEngine` imported from `public/`. |
| Tokenizer loader, sources registry, wasm tokenizers | **Port as content (wasm + derived data)** | Drop global caches; counts become derived data. |
| PNG/charx/byaf/upstream-import parsers, image identity/frames | **Port as content (input handlers)** | Split pure parsing from the fs writes; keep animation (owner, `ea53` 11-02). |
| `search-clauses.js` | **Port as content** | The one search syntax; parsed into the store's condition language. |

### 2.3 interact (`master` @ `5474734`, read through git; the `.worktrees/master` path doesn't exist)

Used as it is (R47). What fits: Layer A modules ask shapes for answers that may be late and out of order and apply only
the latest; `windowing`/`heldKeys`/`cursorPages`/`treeCache` take server-shaped sources; the core widget contract
(pure `init/step/view`, effects as data, pending/confirm/refuse) fits server-authoritative edits and a data-only
display API; the editor's text port with `includes: changeId` and rebase fits server-owned text.

Gaps a thin client on this core hits, to be fixed in interact, not worked around (owner's rule):
- No shape for versioned or partial updates: `watch` means "ask again", nothing applies a delta, nothing keeps
  windowing, counts and held keys consistent at one position.
- No `scaledViewport` (browser height cap with hundreds of thousands of rows); `rangeSelection` and `arrayCompare`
  are in the doc but not exported.
- Palette wired to in-memory `filtered`; typeahead's Find fixed to prefix search; no server-backed ranking.
- Touch dragging not handled; no loading/error states for failed questions.
- No serialisable display API or frame boundary (the core contract is the natural base).

These are interact's backlog, not the app's core; each blocks the page milestones that need it (PLAN.md, build order).

---

## 3. The owner's answers of 2026-11-21, and what the plan derived from each

The owner's general answer: anything the five criteria and the stated requirements settle is the plan's to decide,
not a question. Per question of the first plan:

| # | Asked | Answer | What PLAN.md does |
|---|---|---|---|
| Q1 | How an operation becomes an endpoint | "the sum of all the operations should look like a high quality HTTP API"; module routes where needed | Wire: resource-oriented routes declared by modules, methods and status codes by meaning, ETags from content ids, conditional requests, module routes (OAuth callbacks) |
| Q2 | View versions | The README's "every view has a version" isn't the owner's | A view's version is the log position it was read at; nothing else |
| Q3 | What the page holds | Already clear: cache to save data, render, send what the use needs once | Content cache by content id, as large as the browser grants, evictions reported |
| Q4 | Unit of sent-once | The plan's call; nothing is ever resent (600 KB sent six times was the example) | Content-addressed value tree, references when shorter, holdings per device cache |
| Q5 | What runs on the page | Anything (fully general); Lua→JS exists because sandboxing UI extensions in JS isn't feasible | Placement per module in the composition; the server still owns stored data and shared logic |
| Q6 | Full Lua or a DSL; speed | "we shouldn't be >2x slower than luajit" (interact-design artifact notes); DSL vs Lua: decide by the criteria | Full Lua (LuaJIT's dialect without FFI); the cost is a Lua→JS compiler meeting ≤2x LuaJIT |
| Q7 | Operations vs engine | "operations" was unclear | Plain terms: change functions (module code), indexes (declared, maintained by the engine) |
| Q8 | History in the store | Fine; when things are saved must not be fixed unless one rule is objectively correct | The caller decides when a change is recorded; any range can be squashed later; retention per component |
| Q9 | Forgetting | Erasing with no record is allowed; never restrict; delete reversible by default, purge separate | Delete is a change; purge removes the bytes everywhere |
| Q10 | First-party isolation | "who said the modules would be isolated" | Authority confinement only (references); resource limits only where a budget is handed; no process isolation assumed |
| Q11 | Root core or content | Doesn't know; decide by the criteria | Content: the host runs the root module it was configured with |
| Q12 | Slots | Not the owner's UI decision; a fixed slot list isn't fully general | No predefined slots: every drawn thing is a composition node any transform can match |
| Q13 | Transport | Even 1.4x more than necessary is unacceptable; re-encode images (~95% WebP) | Binary frames over one streamed HTTP response per tab (SSE's text would cost 1.33x), compression with a context kept across frames; images re-encoded on ingest |
| Q14 | Accounts | "account" is not a primitive; the user is; drop "base node" unless justified | Users; no base node (blobs by hash already share bytes) |
| Q15 | Sessions piling up | Answer it: the cost of 10 million previous tabs | Sessions are reused per device, so their number is the peak of tabs open at once; holdings are per device cache |
| Q16 | Offline | "thin client is not a host" | Offline: cached views marked as not current; actions held as pending and sent in order with their preconditions; the server applies or refuses each |
| Q17 | Imports and sites | Too underspecified; design it | Imports are content over the core: input handlers declare by condition what they accept (media type, URL pattern, a content sniff), and one lookup ranks the matches, the person choosing on a tie; sources (sites, repos, folders) implement a source contract the library module defines (browse, search, fetch, link, check for updates, versions, sign-in); a site is contacted only by a module holding a net for it, on the person's action or a job they set up, never implicitly on install or import; external media in imported content waits for a decision per source |
| Q18/Q19 | Encryption; risk texts | Fully general; review offering less: leans yes | Encryption below the engine, for everything; risk text from what the minted reference allows; the review can narrow any need |
| Q20 | Characters as entries | The owner did confirm it | Decided: characters, personas and groups are world entries. Conversation evidence: the 11-11T11:33 questions ("how would one share a lorebook with one or more characters embedded then? what about group chats?") rejected the pick that a character "stays stored as its card"; the round-3 model that followed (characters, groups and personas are entries; cards and lorebooks are file formats) is what `prompt-model.md` states. The confirmation itself is not in the conversation text; it was presumably given on the worldbuilding-intent board |
| Q21 | CharacterLibrary's infrastructure | Zero core: modules, never core | cl-helper's pieces are modules; the core supplies `browser`, cookie jars and device references |

Other corrections from the owner: the Vercel AI SDK is not rejected (the "no vercel ai sdk" line in `prompt-model.md`,
removed in `9ef6f29f0`, was a frustrated reply to an agent); it is a candidate basis for backend modules (§4.1).

Image renditions: the owner's 11-21 note says ~95% quality WebP for images; on 10-29 (`ea53` 10-29T04:34) the owner
asked for thumbnails at 75% quality or lower, 100–200 px. Decided as two renditions made on ingest as derived data (display
images at ~95% WebP, thumbnails at 75% and 100–200 px), each quality a setting on the cascade, since the two statements
are about different uses.

## 4. How the features map onto the core

Each row: the content modules that express it and the core facilities it uses. The last column was "gap" in the first
plan; each gap is now resolved in PLAN.md or names what remains.

### 4.1 Today's app and upstream's core features

| Feature | Content modules | Core facilities | Gap |
|---|---|---|---|
| Characters, cards, card fields, `data.extensions` | library (schemas for card components; characters, personas and groups are world entries) | store entities/components, schemas, declared indexes | — |
| Card formats (png, json, yaml, charx, byaf), export | input handlers (one module per format), exporters | blobs (image by image-data hash), files picked, codec | — |
| Content manager / site importers, default content | site input handlers; default content as a package | net narrowed per site, grant at runtime, jobs | — (imports: §3, Q17) |
| Groups, member activation and generation modes, "every member's greetings in the first message" | chat (one implementation for one or many members), turn | store relations (member of), composition | — |
| Personas (description positions, lock) | personas as entries; prompt parts | settings cascade (persona per path) | — |
| Chats as trees, swipes, branches, bookmarks (pinned/following), sessions, recent history | chat module over store nodes; bookmarks as entities; tips | version graph, ancestry, ordered lists, sessions reused per device | — |
| Greetings with ids, openings, edits identical to an alternative | chat + library | store, content ids, operations refusing on stale text hash | — |
| Chat import (all upstream formats), JSONL import/export | input handlers; exporter | store, jobs | Merging an import that overlaps existing history is unanswered (`2206` 09-21) |
| Backups (chat, settings), data maid | — | store page-level backups and scrubbing; blob lifetimes | — (decided as core) |
| World Info: keys, conditions, recursion, sticky/cooldown, groups, positions, outlets | worlds, lore evaluators, prompt | store condition language with module operators, text index | — |
| Prompt manager, advanced formatting, instruct/context/system/reasoning templates, Author's Note, CFG, logit bias | prompt (sections, placement, budget, render); notes as prompt parts | composition (providers as nodes), settings | — |
| Instruct template detection from the model's chat template | connections | jobs, derived data, net | — |
| Generation types, streaming, stop, logprobs re-roll, itemized prompts | turn steps; adapters; prompt itemization as derived data stored by reference | tasks (stop cancels the turn), streams, jobs, wire parts | — |
| 26 chat completion sources, 15 text completion types, Horde, NovelAI, custom providers | one adapter module per backend; connection = which adapter holds which key. The Vercel AI SDK is a candidate basis (unified interface, providerOptions passthrough, custom-provider spec), to be checked against the per-model logic in `src/` when backends are rebuilt | net + secrets, composition | — |
| Tokenizers | wasm tokenizers; token counts as derived data | wasm runtime, derived data | — |
| Macros (≈80), variables | macros library (filled only in text a person wrote, scope per write) | — | — |
| STscript and ≈250 slash commands, closures, debugger | commands module; an STscript interpreter module | composition (commands as nodes), kernel | — (owner: "kinda suck but may be useful for compat") |
| Tags, folders, favorites, filters, bulk edit, saved views | tags, library views | condition language, declared counts (folder and tag counts as indexes) | — |
| Backgrounds, themes, custom CSS, MovingUI | looks, theme module | display API | — (no predefined slots: a theme wraps or replaces the style nodes) |
| Looks (name styles, sanitizer, shared looks, fonts) | looks | blobs (fonts, pictures), settings cascade | — |
| Users, admin, basic auth, IP/host whitelists, SSO headers, CSRF, rate limiting | accounts content over the host module | users, wire with handed-in authentication | — |
| Secrets (63 keys, rotate, multiple per id) | secrets | store (current-only), net | — (encryption at rest covers it) |
| Server config, server plugins (Express routers) | settings; plugins become modules | wire | — (module-declared routes) |
| Extension management (git install, updates) | package installer over a catalogue | grant install review, files, net | — |
| Stats | stats as derived data | store, derived data | — |
| Data Bank / attachments, scrapers | data bank module; scrapers as input handlers | blobs, store, jobs | — |
| Reasoning capture, templates, effort | turn step parsing replies once on arrival | — | — |
| Tool calling, stealth tools | tools as module exports run server-side | kernel, composition | — |
| Multimodal inlining, per-message image galleries | adapters; media components | blobs | — |
| Web search routes, YouTube transcript, speech recognition | search tools; transcript scraper; speech recognition | net; page device reference (mic) | — (page-placed module with the mic reference) |
| Welcome screen, permanent assistant | app piece content | display | — |
| Editor (one component, macros as tokens, overlays) | editor extensions in the app; core in interact | display API, interact editor | — (the editor is a display element module) |
| Worldbuilding (views, regions, selections as filters, bulk jobs, relations, loops) | worlds | ordered lists, conditions, declared counts, bounded jobs | — |
| Search everywhere, search history | search syntax module; history as entities | `words`, conditions | — |
| Settings cascade, level slider, order/on as settings | settings | store (statements as changes at nodes) | "preset" as a level is open (settings.md) |
| Drafts (box text kept until sent, two tabs typing) | chat box content | page cache | — (PLAN, Page host: offline) |
| Install, launcher, updates | outside the core (the launcher) | — | — |

### 4.2 Upstream's built-in extensions

| Extension | Content modules | Core facilities | Gap |
|---|---|---|---|
| Regex (display, input, output, WI, reasoning, slash) | text rules: one feature (backlog) — applied at the turn's steps by composition, displayed as a derived view of exact text | composition (wrap/insert at steps), derived data | Design of text rules itself is open (backlog: how users think of it) |
| Quick Reply (sets, auto-execute triggers) | commands with affordances; triggers as watches or composition at steps | composition, watch | — |
| Connection manager (profiles) | connections (a profile = adapter + key + settings statements) | settings cascade, secrets | — |
| Memory / Summarize | summarize arcs as content, writing prompt parts | jobs, derived data, composition | — ("why would this be builtin") |
| Vectors (embed chats, files, WI; inject; force-activate) | vectors module from the catalogue; a lore condition operator "similar to" | `infer` or net (embedding APIs), a vector index as a hold, store module-defined condition operator | Vector index host module is only sketched (draft `vectors` hold): must be specified |
| Expressions (sprites, VN mode, classify) | expressions module | infer/net, blobs, display | — |
| TTS (27 providers, streaming narration) | TTS module, one adapter per provider | net + secrets, page media reference | — (page-placed module with the audio reference) |
| Stable Diffusion / image gen (24 sources, interceptor, tool) | image gen module; trigger phrase as a wrap of the turn's first step; tool export | composition, net, blobs, jobs | — |
| Gallery | gallery views over blobs | blobs, display | — |
| Translate (8 providers, display text) | translate as a derived view of exact text (never a stored `display_text`) | net, derived data | — |
| Caption | captions as derived data on media | infer/net, derived data | — |
| Token counter | a view over derived token counts | derived data | — |
| Assets (bgm, ambient, live2d, vrm) | assets module | net, blobs, page media, framed area (WebGL) | — (framed area with WebGL) |
| Data Bank | see 6.1 | | |

### 4.3 Installed third-party extensions and CharacterLibrary

Most installed extensions would not load in this checkout (modules and events they import are gone); rows describe
what they do.

| Extension | Content modules | Core facilities | Gap |
|---|---|---|---|
| GroupGreetings (group-only greetings, random or ask) | already decided as the group's first message (every member's greetings); group-only greetings are a card component | store, composition | — |
| Notebook (note tabs, floating panel) | notes entities per user/chat | store, display | — |
| PromptInspector (see, edit or cancel the final prompt before sending) | a wrap of the turn's render step that asks the person | composition (wrap), ask (async over a page reference), tasks (cancel) | — |
| TopInfoBar (chat switcher, search highlight, profile switcher, status) | views over sessions, bookmarks, connections; search overlay | wire views, conditions | — |
| TypingIndicator | a view of the turn task's state | wire views, tasks | — |
| WorldInfoInfo (what came up, sticky countdowns, the empty case) | the activation record stored with each reply (decided) | store | — (it patched `console` because no record existed) |
| st-custom-fonts | looks fonts (blobs), theme | blobs, display | — |
| ST-tabbyAPI-loader (list/load/unload models on a backend, progress) | a backend-management module | net + secrets, jobs, streams | — |
| GuidedGenerations (≈20 tools: guided reply/swipe/continue, persistent guides, thinking, trackers, own LLM calls per profile) | each tool a module: steps inserted or wrapped in the turn, prompt parts with conditions, state on the tree; its own model calls through an adapter it is handed, never switching the person's connection | composition, store (state at nodes), adapters as references | — ("implies missing core functionality": the composable turn is that functionality) |
| Flowchart (graphs triggered by app changes, commands, buttons; nodes: model calls, chat/card/lore edits, variables, regex, any command, Execute JS, HTTP) | a flow module; triggers are watches and commands; Execute JS is `sandbox:load` on a `js` runtime holding only what the flow was granted; HTTP is a granted net | kernel (sandbox as a reference content may hold), watch, grant | — |
| MoonlitEchoesTheme (restyles ≈50 elements, chat styles, theme presets, observes the whole DOM) | a theme module | display | — |
| Smart-Dialogue-Colorizer (colour per speaker from avatar pixels) | message styling per thing along the cascade (backlog); dominant colour as derived data (wasm image analysis) | derived data, settings cascade, looks | — |
| Timelines (all chats of a character as one tree, jump, branch, switch swipe) | a view over the version graph | store children/ancestry, wire views | — |

**SillyTavern-CharacterLibrary.** The owner's custom protocol is **cr-repo**: a JSON bundle of records (a `cr-type`
marker, records with a ref and metadata) read as a character source; it lives in `modules/providers/crrepo/` plus
two lines of the module loader, and is left out. Everything else:

| Feature | Content modules | Core facilities | Gap |
|---|---|---|---|
| Library grid, search with prefix filters, tri-state tag filter, advanced rule filter, filter presets, sorts, random, favorites first | library views; filters and presets as saved conditions | conditions, declared indexes, cursors | — |
| Detail modal: details rendered from card HTML/CSS, edit with diff, chats, gallery, related, versions | library; card HTML through the rich-text constructor | display, store history | — (rich text in a framed area) |
| Version history (snapshots, restore, remote versions, diffs) | the store's own history; remote versions as a provider read | store history and revert | — |
| Card updates from the source site (field and lorebook-entry diffs, resumable batch) | provider modules; update jobs | jobs, net, store | — |
| Provider link, bulk auto-link | provider modules (one per site) writing a link component | store, jobs | — |
| Import (URL lines, drag and drop, duplicates) | input handlers (the one lookup) | blobs, store | — (imports: §3, Q17) |
| Media localization (download remote media in card text, SSRF and size checks, dedupe by hash, a queue surviving reload; rewrite chat media) | localization module; a derived view maps remote URLs to local blobs (no rewriting stored text) | jobs, blobs, `net:only`, derived data | External media policy (backlog) |
| Gallery extractors for 10 image hosts (MEGA decryption) | extractor modules (wasm where heavy) | net, wasm, blobs | — |
| Unique gallery folders, duplicates finder, orphans | gallery over blobs by hash; duplicates as a query | blobs, conditions | — |
| Tags manager: rename/merge/delete, case duplicates, alias rules, undo | tags | store (rename by id is one write), history | — |
| Multi-select, bulk export/delete, bundles (ZIP of cards, chats, gallery, lorebooks) | selection as a filter plus exceptions (decided); bundle exporter | bounded jobs, blobs | — |
| Playlists | playlists as ordered lists | ordered lists | — |
| Chats view over every character and group, edit/delete messages, bind a lorebook to a chat | chat views across trees | store, conditions | — |
| Lorebook manager, "used by", AI lorebook generation from URL/MediaWiki/own characters | worlds; a generation module with review | net, adapters, jobs | — |
| AI tools: creator studio (per-field generation, span edit, brainstorm), recommender (map-reduce over the library), CSS assistant | modules over adapters | adapters as references, jobs | — |
| Site providers: Chub, Botbooru, Pygmalion, Wyvern, CharacterTavern, CharaVault, JannyAI, JanitorAI, Saucepan, DataCat (browse, follow sync, favorites, timelines, linked lorebooks, expression sprites) | one provider module per site over a provider contract that is itself content | net with cookies, redirects and streamed downloads; secrets for tokens and passwords (never in settings) | Logins kept in a server-side session per site: needs a cookie jar on `net` (draft lists cookies as a gap) |
| JanitorAI through a headless browser over CDP; Cloudflare clearance | provider module | `browser` host module | `browser` only sketched (gap 5) |
| Userscript bridge: requests from the person's own browser with its cookies for two hosts | provider module | — | — (a page-placed module holding a reference to the companion program in the person's browser, granted like any reference) |
| cl-helper server plugin (thumbnails from disk, per-site logins, pinned proxies, local Chromium, self-update) | dissolves into: thumbnails as derived data, logins into secrets + net, proxies into `net:only`, Chromium into `browser`; self-update into the package installer | derived data, net, secrets, browser, grant | — (modules, never core) |
| Mobile gestures, sheets, haptics, back handling | page UI | display, device references | — |

### 4.4 What the mapping needed beyond the first plan, and where PLAN.md now has it

1. Endpoints and module-declared routes: PLAN, Wire.
2. Work on the page (in-browser models, audio, mic, classifiers): PLAN, Page host (anything may run on the page).
3. Display elements, whole-app styling, framed areas with WebGL, the editor, card HTML, floating panels: PLAN, Root and
   Page host (no predefined slots).
4. A vector index: a module over a `hold` (an index outside the store) with the store's module-defined condition
   operator; the core needs no vector-specific host module.
5. `proc`, `infer`, `browser` host modules: PLAN, I/O.
6. Merging an imported chat that overlaps existing history: the chat module's import handler (content); unanswered
   since 09-21, decided when chat is rebuilt.
7. Text rules (regex) need their own design first (backlog), as content.
8. Users and offline: PLAN.
9. A net through the person's browser (CharacterLibrary's userscript bridge): a page-placed module holding a reference
   to that companion program; a cookie jar on the server's `net`: PLAN, I/O.

