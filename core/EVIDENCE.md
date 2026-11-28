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


The bar the result is judged by: "modular, DIP, fully general, zero tech debt, infinitely extensible … then it's not good enough"; "you are expressly forbidden to build the wrong architecture. i don't care if it's 'easier' or 'quicker'" (`6a1b` 11-20T15:54–55).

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
| `store/order.rs:14-607` | **Reuse, with changes** | The counted skip list; generalise `List` to a caller-owned id; drop `:615-708` (chat openings, conversion step). |
| Depth jump pointers (`sessions.rs:1659-1745`) | **Reuse the algorithm** | O(log d) ancestry: what "filter rows by ancestry" needs. The rest of `sessions.rs` is chat-specific. |
| `search/*` | **Reuse BM25, tokenising, block maxima, pairs, with changes** | Cut imports of `store::carriers`/`kinds`/tags; generic scopes and filters; plug in as `words` under the condition planner; redesign the layout (5.5 GB live; 91% of one reply's 442 derived entries; the bulk of the 23x write amplification). |
| `history.rs`, `state.rs`, `chat*.rs`, `tips.rs`, `choices.rs`, `drafts.rs`, `prune.rs` | **Not core; reference for modules** | Linear per-field history, snapshot revert, chat-only O(depth × changes) state-at-message, unbounded recursion in `state::active` (`state.rs:512`). The version graph replaces them; their behaviour returns as content. |
| `library*`, `tags*`, `books*`, `book_stats`, `relations`, `references`, `world_*`, `greeting_index`, `names_offer`, `overview`, `sorts`, `carriers`, `searched`, `local_import`, `entry_*`, `stats`, `token_cache` | **Not core** | Domain. They specify what the chat, library, tags and worlds modules' schemas and indexes must give (counts per folder/tag, relation lists, names by fold, the top of a cell). |
| `bulk.rs` | **Must not be reused** | Duplicates the write path and reaches into other modules' internals. |
| `store_binding.rs` | **Must not be reused** | 73 napi items of SillyTavern reads; `chat_read_sync(op)`/`world_read(op)` dispatch on operation-name strings. Keep only the napi plumbing patterns (async tasks, deferred promises, BigInt). |
| `load.js`, `wasm.js`, `wasi-worker.js`, `platform.js`, `fetch.js` | **Reuse, with one change** | Build by source hash, native first, wasm fallback. Narrow the WASI preopen from `/` to the data directory (`wasm.js:12-17`). |

How the store's operations relate to the engine's compiled derivers (Lua operations at commit vs Rust index
maintenance declared by schema) is decided in PLAN.md (Store: change functions are module code; indexes are declared and maintained by generic engine code).

### 2.2 Server (`src/`) and `packages/`

| Code | Verdict | Why |
|---|---|---|
| `packages/server-ui`, `protocol`, `page/client.ts` | **Must not be reused as core; ideas kept** | Combined dispatch (`/api/ui/action`, `/api/ui/read`, branching on `body.type`, `index.ts:286-417`); chat words in the core (`ChatOwner`, `followChat`, `chat.show`); a filesystem path as user identity; versions from a clock, not commit positions (`index.ts:149`); no holdings, so whole views are re-sent (alternatives' growing 40/160/640 windows); views don't declare reads, so `ui-wiring.js` and URL regexes map commits to views by hand; push rides the old characters SSE route with `*-changed` pings (pull after push); reconnect re-opens every view in full; looks handled in the generic client; per-tab state in area-local Maps, lost on restart. Kept as ideas: answers streamed in parts, own views first, other tabs after; newest-wins per view. |
| `packages/lint` | **Keep the rules** | declared-imports, no-cycle, no-module-state, no-html-strings, banned page globals (only the wire client talks to the server). Add: server-side no module state / no EventEmitter, no domain words in core packages, `indexedDB` only in the content cache. |
| `packages/areas/*` | **Not core** | Their `protocol.ts` schemas and `Ports` lists document what each feature needs; their identities by avatar filename and English refusal strings must not carry over. |
| `packages/occlusion` | **Not core** | The backlog says it models painting by intuition; ask the browser or remove. |
| Event emitters: per-store `events`, tags emitter, `savedViewsEvents`, `server-events.js` | **Must not be reused** | An event bus. |
| `/api/characters/changes/stream`, URL-regex push hook (`server-startup.js:83-97`), commit-to-view mapping (`ui-wiring.js:593-637`) | **Must not be reused** | Pull after push; a component compensating for a missing contract. |
| `server-main.js`/`server-startup.js` assembly | **Must not be reused** | No DI, 34 fixed mounts, `globalThis.DATA_ROOT` in 14 files, a patched global `fetch`. |
| `user-stores.js`, `ui-wiring.js`, `request-session.js`, `session-presence.js`, `tab-views.js` | **Must not be reused** | Module-level Maps, domain conversion tables, imports of page code, sessions bound to chats and greetings, characters named by avatar filename. |
| `settings-cascade.js`, `settings-document.js`, `settings-model/` | **Must not be reused** | Two level vocabularies (`tab…default` vs `default, preset, user, group, character`), opened per request, reads secrets. The cascade returns as a content module over the store. |
| `endpoints/secrets.js` | **Must not be reused** | Values readable back to the page under config; R48 wants `put` only. |
| `users.js` (node-persist accounts) | **Must not be reused** | Accounts are a redesign. |
| `macro-facts.js`; the page sending its tokenizer choice | **Must not be reused** | The page supplies facts the server owns. |
| `src/prompt/` (section model, placement, budget, text/chat renderers) | **Port as content** | The decided prompt model; replace the import-time provider registry with modules handed in; inputs from references, not disk and store reads inside builders. |
| Backend request builders (`kobold-`, `novel-`, `textgen-`, `chat-completion-generation-data.js`), the compact stream encoder | **Port as content (adapters)** | Mostly pure; drop module-level `generationBuffers`/stop Maps for tasks and jobs; saving the reply leaves the stream (it is a step of the turn). |
| `world-info/activation.js`, `key-matching.js`, `timed-effects.js` | **Port as content** | Pure apart from injected counter and random; becomes the lore evaluators over world entries. |
| `chat-codec.js`, `message-scope.js`, `macro-substitution.js` | **Port as content** | Pure; replace the singleton `MacroEngine` imported from `public/`. |
| Tokenizer loader, sources registry, wasm tokenizers | **Port as content (wasm + derived data)** | Drop global caches; counts become derived data. |
| PNG/charx/byaf/upstream-import parsers, image identity/frames | **Port as content (input handlers)** | Split pure parsing from the fs writes; keep animation (owner, `ea53` 11-02). |
| `search-clauses.js` | **Port as content** | The one search syntax; parsed into the store's condition language. |

### 2.3 interact (`master` @ `5474734`, read through git; the `.worktrees/master` path doesn't exist)

Used as it is. What fits: Layer A modules ask shapes for answers that may be late and out of order and apply only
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

