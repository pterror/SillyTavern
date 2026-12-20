# Backlog

## Architecture

- Replace `POST /api/ui/action` and `/api/ui/query` (`packages/server-ui`) with one HTTP endpoint per operation.
- Make the `worldbuildingJobStep` store event (worldbuilding job steps to tabs) a store watch.
- Replace worldbuilding relations' fractional `position` and radix tree with one ordered list (`engine/src/store/order.rs`) per book, relation kind and target, placed by the source it goes after; exports write each list's order as its array order.
- `src/` imports `public/scripts/hash-utils.js`: move code both sides use into a shared package.
- Top-down rewrite toward the 30k-line goal (~260k now; not a hard budget): architecture first, then rebuild each feature into it, deleting its old code in the same change. Direction, not settled: the extension-points design, `docs/design/modules.md` at 362049b6f.
- Worldbuilding overview updates that slow with scroll: blocked on the store watch.
- Accounts redesign.
- Store integrity: `core/engine` has scrubbing and backups (716be8d3d); missing: restore, repair of a damaged block on read, a content-hashed blob store with pins and per-account charges, all in the app's `engine/`.
- Request timing in the architecture, no per-endpoint code: time per step (store reads, queue waits, engine calls, each answer part), answer size and its large parts from the answer's one serialization (no extra pass); total covers the whole request. Always measured; sent as Server-Timing only on request (a few hundred bytes is a large share of a typical answer).
- Fold in the SillyTavern-CharacterLibrary extension without its custom protocol: first inventory everything it does from its code, as architecture input, then build it from its libraries.

## Upstream

- Connection settings from upstream `09715ac74`: atomic endpoint/key/model changes, endpoint-bound credentials, redaction of echoed credentials.

## Settings

- Settings redesign, undecided: each feature `3c14df094` removed (regex scripts, quick replies, Data Bank, expressions, TTS, image generation, vectors, translate, memory); a command palette over every action and setting, on interact's keybinds and list. Rebuilt features keep upstream fixes: late TTS readiness (`34c64d4ec`), ElevenLabs v4 (`7f5b14760`), llama.cpp embedding model selection (`a3dbc3858`), vector label association (`d4c16a106`), regex with no open chat (`44de27b9d`), NanoGPT image URL/error responses (`94b97b7c9`).
- Level slider: labels and counts run together ("DefaultPreset93User…").
- Context size: read it for the connected model instead of "derive context size" writing it into the preset's `max_length`.
- Move backgrounds into the theme; rename `__transparent`, `_black`, `_white`; fix `__transparent`'s odd size.
- Replace dialogue colorizing with per-thing message styling, cascading through the settings/looks levels.

## UX

- UX pass per feature, after worldbuilding: fewer settings, settings next to what they affect, one consistent UI (prior art: ~/git/cyoa, ~/git/pteraworld/src/games), fewer affordances; hold each feature to UX principles: no needless mouse travel, clicks or steps, no clutter, nothing to memorize, no condescending wording.
- Move every piece (the swipe list most of all) from its own ad hoc build to interact and one design system.
- Rewrite every label, hint and message written under the old "clear to a layperson" rule.
- Touch: swipe gestures and swipe menus; remove long press (`addLongPressEvent`, `public/scripts/world-links.js`); a marking menu with left/right as previous/next.
- Context menu mnemonics: underline each action's access letter; pressing it chooses the action.
- Search: filter pills; keyboard use; `"a b c"` vs `name:"a b c"`; LRU cache for repeated searches.
- Search history in every search box: Up/Down and a dropdown on focus, each entry deletable; saved searches and saved views are one thing, in every box; one screen manages it all. Each message's swipes get their own history; a card's greetings one separate from any chat's first message. Undecided: record on Enter or on acting on a result; repeats move to the top; no limit; kept with the account; recording pausable.
- Arbitrary layout: any action can get a control (button, shortcut, gesture, placement).
- Delete `TYPE.movingUiPreset` (31) and `movingUiLayout` (33) in `src/library-codes.js` (read by nothing, conversion leftovers); retire the codes, never reuse them.
- Remove branch navigation (`extra.branches` is still written in `src/chat-engine.js`); design better bookmark navigation.
- Tree editing (insert, cut, delete; as a branch or in place); real deletion in the tree. Cut in both variants; only cut-from-this-path (copying what's shared) exists.
- Decide what is a tab: settings, the character list, character info, editors, the swipe viewer, dialogs?
- Make the menu and the command palette two views of one action set (now they differ: Help in both, others in one).
- Next page scrolls to the top, previous page to the bottom (only when already at the edge).
- Toasts with a details popup; copying could show one saying it copied.
- Batch management of most things.
- Smaller thumbnails (e.g. 75% WebP).
- Turn links to ST docs into internal docs. Hotkey rebinding.
- Distinct default colors for {{user}} / {{char}} / {{group}}.
- Engine indexes for closed-folder counts and per-tag counts (none kept now), like other indexes.
- Tags on bookmarks, messages, greetings. Favorite tags instead of a binary favorite (prior art: e-hentai). Per-user bans of tags, authors etc.; local vs exported tags.
- Browse chats by latest message. Chat/bookmark tagging; cross-character chat search. Export from any message.
- Startup: drop unneeded steps and stop running steps in series; a service worker; remove every reload request beyond the first.
- Install and update with nothing to install first, nothing to build and nothing to run by hand; the app keeps itself current, with a way back. Constraints: `docs/design/install-and-update.md`.

## Chats, greetings, characters

- Jump to a swipe / show a greeting in the chat, from the swipe list and elsewhere.
- Greetings: an in-chat greeting equal to a card greeting links to it (card edits update the chat; chat edits can be applied to the card); editing it twice with no message between doesn't keep the first edit as a swipe; its arrows step through the card's greetings, skipping edits. Optional: per-greeting edit time, maybe history (needs design). Greeting taglines; storage undecided.
- Example messages: server side, rendered and edited like messages, one turn at a time; newlines are normal markdown.
- Unify group chats with regular chats.
- Store identical itemization configs once, by reference (`recordItemization` stores each whole).
- Persona per path. Quiet prompt drop.
- Multiplayer chats (a mutex is an acceptable compromise).
- A {{char}} mention could pull in that character's definitions.
- Lorebook actions per entry and per field; rename as one server action. Character rename plus group membership as actions.
- Mad libs / multiple-choice greetings, generalized.

## Editor

- One editor component for every feature and every prompt text field (`docs/design/editor.md`); three exist: the chat text editor, worldbuilding's CodeMirror, the swipe list's textareas.
- Unsaved edits: dirty-state behavior needs design.
- Text rules: first learn how users think of them (when they need find and replace, what edits they make to a message, which bad card formats they patch, display regex such as a statblock as rich HTML); then the user decides the design. Once built, a prompt-only rule keeps the original stored text on Continue (`e2bd69112`). Imported regex presets are presets with `regex/*` settings nothing reads.
- LLM rewrite actions (tense, proofreading, person) with an inline diff.

## Worldbuilding and lore

- Worldbuilding preview screen: type text or pick messages and see which entries come up, what brought each up and what the budget cut, drawn in their looks; sample text kept per world; mockup linked from `docs/design/worldbuilding.md`. It should have shipped with the page.
- Redesign "Lorebook entries used for this reply" with worldbuilding; activation records and per-message trigger highlighting. The Look screen has no control for a mark of a non-latest reply.
- A card's own book name isn't editable on its page (`WorldPage.tsx`).
- Give global lorebooks a real order instead of the leading-space hack.
- Import: card `enabled` vs ST `disable`; a book reporting 19 entries renders none.
- Chat ↔ lorebook reverse map. Import lorebooks from a folder, like cards.
- Per-branch lorebook entries; conditional entries (if...then); "scan depth cannot exceed 1000" (`MAX_SCAN_DEPTH`); hide triggers and scan depth on constant entries.
- State beyond layer 1: time, meters, items, crafting, rollback, per-character histories, a composed turn pipeline, consistency agents. State values can be rules over other state values (a schedule: "evenings: in the Tankard"); the state layer, worldbuilding views and activation build in nothing about time or place.
- Sandboxed per-card scripted tools.
- Guided Generations exists, so core functionality is missing. Capability parity with other frontends (Marinara Engine's Noodle, Talemate).

## Other

- External media: replace `forbid_external_media` and its per-chat allow. Fetch nothing external without a user action, not even once on import; shared content (cards, worlds, their looks' fonts and pictures) carries its own files by hash; other external content waits in place and loads by a remembered per-source decision.
- Logging: stop dumping whole prompts and the like and logging successes; make it short and structured.
- Make `LibraryEngine.query` readable.
- Tokenizer leftovers: opt-in hosted count endpoints, request-time alias lookup, unresearched model families.
- Rename the app to Icarus. Tentative icon: `~/icarust.svg` (not final, looks slightly off).
- High-quality passes over the docs, the UX and the in-app help.
- Native apps.
- Cloud sync.
- Card image formats: export writes only PNG (`src/character-card-parser.js` has no WebP/JPEG writer); a WebP/JPEG avatar exports PNG bytes under its own extension and Content-Type. No AVIF/GIF cards, no CharX export. Check whether other tools read the `PNGC` chunk.
- Budget tracking, management, enforcement (money).
- Opt-in encryption at rest in the app (`core/engine` has it, 716be8d3d). A CLI for the engine and one for the app.
- Auto-install and manage llama.cpp / koboldcpp / ollama and models (optionally TTS and image gen).

## Tests

- Test suite run time under a minute, ideally under 15 s.
- Tests simulating packet loss, slow connections, high latency.
- Server `chats-import` test is flaky or failing.
