# Backlog

## Architecture

- Replace `POST /api/ui/action` and `/api/ui/query` (`packages/server-ui`) with one HTTP endpoint per operation.
- Worldbuilding job steps reach tabs through a store event (`worldbuildingJobStep`); make it a store watch.
- Worldbuilding relations still keep a fractional `position` and a radix tree; replace both with the ordered list
  (`docs/design/ordered-lists.md`, World relations).
- `src/` imports `public/scripts/hash-utils.js`; move code both sides use into a shared package.
- ~260k lines against the 30k goal (not a hard budget): a top-down rewrite, the architecture first, then each area
  rebuilt into it, its old code deleted in the same change. Direction, not settled detail: the extension-points
  design, `docs/design/modules.md` at 362049b6f.
- Worldbuilding overview updates slowing with scroll wait for the store watch.
- Accounts redesign.
- Store integrity: `core/engine` has scrubbing and backups (716be8d3d); missing are restore, repair of a damaged block
  on read, a blob store with content hashes, pins and per-account charges, and all of it in the app's `engine/`.
- Request timing built into the architecture, no per-endpoint code: each step's time (store reads, queue waits, engine
  calls, each part of an answer) and the size of the answer and its large parts, from the one serialization the answer
  needs anyway, never an extra pass; the total covers the whole request. Always measured, sent as Server-Timing only
  when the request asks (a few hundred bytes is a large share of a typical answer).
- Fold in the SillyTavern-CharacterLibrary extension, without its custom protocol: first an inventory of everything it
  does, from its code, as input to the architecture, then built from its libraries.

## Upstream

- Connection settings, from upstream `09715ac74`: atomic endpoint/key/model changes, endpoint-bound credentials,
  redaction of echoed credentials.

## Settings

- Settings redesign (`docs/design/settings.md`), still to decide: each feature `3c14df094` removed (regex scripts,
  quick replies, Data Bank, expressions, TTS, image generation, vectors, translate, memory); a command palette over
  every action and setting, built on interact's keybinds and list. A rebuilt feature keeps upstream's fixes: late TTS
  readiness (`34c64d4ec`), ElevenLabs v4 (`7f5b14760`), llama.cpp embedding model selection (`a3dbc3858`), vector
  label association (`d4c16a106`), regex with no open chat (`44de27b9d`), NanoGPT image URL/error responses
  (`94b97b7c9`).
- Level slider: its labels and counts read run together ("DefaultPreset93User…").
- Context size: read for the connected model instead of written into the preset's `max_length` by "derive context
  size".
- Backgrounds into the theme; rename `__transparent`, `_black`, `_white`; `__transparent` is an odd size.
- Message styling per thing, cascading through the same levels as settings and looks, in place of dialogue colorizing.

## UX

- UX pass, one area at a time, after worldbuilding: fewer settings, settings next to what they act on, one consistent
  UI (prior art: ~/git/cyoa, ~/git/pteraworld/src/games), fewer affordances; every area held to UX principles as a
  whole, among them no unnecessary mouse travel, clicks or steps, no clutter, nothing to memorize, no condescending
  wording.
- Every piece (the swipe list most of all) is built its own way; move them to interact and one design system.
- Rewrite every label, hint and message written under the old "clear to a layperson" rule.
- Touch: swipe gestures and swipe menus. Remove long press (`addLongPressEvent`, `public/scripts/world-links.js`).
  A marking menu, left and right on it being previous and next.
- Clipping: any overlay (dialog, popover, drawer) hides what's under it, the main area included, in any mode, as the
  user's choice (only with a fully transparent background); no setting offers it, and since e9bed130f nothing clips the
  chat. One engine: `drawer-stack.js`'s clipping and the unused `packages/occlusion` become one.
- Context menu mnemonics: underline each action's access letter; that letter chooses it.
- Search: filter pills; keyboard use; `"a b c"` vs `name:"a b c"`; repeated searches cached (LRU).
- Search history in every search box: Up/Down and a dropdown on focus, each entry deletable; saved searches and saved
  views are one thing, in every box; a screen to manage it all. Each message's swipes have their own history, a card's
  greetings one apart from any chat's first message. Undecided: recorded on Enter or on acting on a result, a repeat
  moves to the top, no limit, kept with the account, recording can be paused.
- Arbitrary layout: any action can be given a control (button, shortcut, gesture, placement).
- `TYPE.movingUiPreset` (31) and `movingUiLayout` (33) in `src/library-codes.js` are read by nothing: conversion
  leftovers to delete (retire the codes, never reuse them).
- Remove branch navigation; design better bookmark navigation. `extra.branches` is still written (`src/chat-engine.js`).
- Tree editing (insert, cut, delete; branch or in place); real deletion in the tree. Cut in both variants; only cutting
  from this path, copying what's shared, exists.
- Decide what should be a tab: settings, the character list, character info, editors, the swipe viewer, dialogs?
- The menu and the command palette offer different actions (Help in both, others in one); make both views of one set.
- Next page scrolls to the top, previous page to the bottom (only when already at the edge).
- Toasts with a details popup; copying could say so.
- Batch management of most things.
- Smaller thumbnails (e.g. 75% WebP).
- Links to ST docs become internal docs. Hotkey rebinding.
- Distinct default colors for {{user}} / {{char}} / {{group}}.
- The engine keeps no count of closed folders and none per tag; keep both like other indexes.
- Tags on bookmarks, messages, greetings. Favorite tags, not a binary favorite (prior art: e-hentai). Banning tags,
  authors etc. per user; local vs exported tags.
- Browse chats by latest message. Chat/bookmark tagging; cross-character chat search. Export from an arbitrary message.
- Startup: drop steps not needed and stop running them in series; a service worker; carve out every reload request
  counted above 1.
- Install and update as `docs/design/install-and-update.md` describes.

## Chats, greetings, characters

- Jump to a swipe / show a greeting in the chat, in the swipe list and outside it.
- Greetings: an in-chat greeting equal to a card greeting links back to it (editing the card's updates the chat; an
  edit in the chat can be applied to the card); editing it twice with no message after doesn't keep the first edit as
  a swipe; its arrows step through the card's greetings, skipping edits. Optionally when each was edited, maybe its
  history (needs design). Greeting taglines; where stored is undecided.
- Example messages: server side, rendered and edited like a message, one turn at a time; newlines are normal markdown.
- Unify group chats with regular chats.
- Identical itemization configs stored once, by reference (`recordItemization` stores each whole).
- Persona per path. Quiet prompt drop.
- Multiplayer chats (a mutex is a fine compromise).
- A {{char}} mention could bring in that character's definitions.
- Lorebook actions per entry and per field; rename as one server action. Rename character plus group membership as
  actions.
- Mad libs / multiple-choice greetings, more generic.

## Editor

- One editor component for every area and every text field that goes into the prompt (`docs/design/editor.md`); three
  today: the chat text editor, worldbuilding's CodeMirror, the swipe list's textareas.
- Unsaved edits: dirty behavior needs design.
- Text rules: find out how users think of them (when they'd need find and replace, what edits they'd make to a
  message, what bad card formats they'd patch, regex for display such as a statblock as rich HTML), then the user
  decides how they work. When built, a rule that only changes the prompt keeps the original stored text on Continue
  (`e2bd69112`). Imported regex presets are presets stating `regex/*` settings nothing reads.
- LLM rewrite actions (tense, proofreading, person) with an inline diff.

## Worldbuilding and lore

- Worldbuilding's preview screen (`docs/design/worldbuilding.md`, Screens): it should have shipped with the page.
- "Lorebook entries used for this reply" redesigned with worldbuilding; activation records and per-message trigger
  highlighting. A mark of a reply other than the latest has no control on the Look screen.
- A card's own book's name isn't editable on its page (`WorldPage.tsx`).
- Ordering global lorebooks needs a real order, not a leading-space hack.
- Import: card `enabled` vs ST `disable`; a book saying 19 entries but rendering none.
- Chat ↔ lorebook reverse map. Import lorebooks from a folder like cards.
- Per-branch lorebook entries; conditional entries (if...then); "scan depth cannot exceed 1000" (`MAX_SCAN_DEPTH`);
  triggers and scan depth hidden on constant entries.
- State beyond layer 1: time, meters, items, crafting, rollback, per-character histories, a composed turn pipeline,
  consistency agents. State values can be defined by rules over other state values (a schedule: "evenings: in the
  Tankard"); nothing about time or place is built into the state layer, worldbuilding views or activation.
- Per-card scripted tools, sandboxed.
- Guided Generations existing implies missing core functionality. Capability parity with other frontends (Marinara
  Engine's Noodle, Talemate).

## Other

- External media: replace `forbid_external_media` and its per-chat allow. Nothing external is fetched without the
  user's action, not even once on import; shared content (cards, worlds, their looks' fonts and pictures) carries its
  own files by hash; anything else external waits in place and loads by a decision per source, remembered.
- Logging dumps (whole prompts and the like) and logs successes; make it short and structured.
- `LibraryEngine.query` is unreadable.
- Tokenizer leftovers: opt-in hosted count endpoints, request-time alias lookup, unresearched model families.
- Rename the app to Icarus. Tentative icon: `~/icarust.svg` (not final, looks a little off).
- High-quality passes over the docs, the UX and the in-app help.
- Native apps.
- Cloud sync.
- Card image formats: export writes only PNG (no WebP/JPEG writer in `src/character-card-parser.js`), and a WebP/JPEG
  avatar exports PNG bytes under its own extension and Content-Type. No AVIF/GIF cards, no CharX export. Check whether
  other tools read the `PNGC` chunk.
- Budget tracking, management, enforcement (money).
- Encryption at rest (opt-in) in the app (`core/engine` has it, 716be8d3d). A CLI for the engine and one for the app.
- Auto-install and management of llama.cpp / koboldcpp / ollama and models (optionally TTS and image gen).

## Tests

- Bring the test suite's run time under a minute, ideally under 15 s.
- Tests simulating packet loss, slow connections, high latency.
- Server `chats-import` test flaky or failing.
