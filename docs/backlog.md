# Backlog

## Architecture

- Replace `POST /api/ui/action` and `/api/ui/query` (`packages/server-ui`) with one HTTP endpoint per operation.
- Worldbuilding job steps reach tabs through a store event (`worldbuildingJobStep`, `src/user-stores.js` →
  `src/ui-wiring.js`); being told about a change is a store watch, not an event bus.
- Worldbuilding's `navigate` still has a `named` destination (a world by name, for the old page); worlds are named by id.
- Worldbuilding relations still keep a fractional `position` (`relations::position_between`) and a radix tree over it;
  replace both with the ordered list (`docs/design/ordered-lists.md`, World relations).
- Library pushes only say something changed and the page re-reads (`/api/characters/changes`, `/batch`,
  `groups-`/`tags-`/`views-changed`; `getCharacters()` after each action, a fav toggle is four requests; a held
  character's re-read rebuilds the open editor after every save). The push carries what changed; an action's answer
  carries what it changed. Reprinting the list is prohibitively expensive.
- A chat state push for another tab's change is dropped if it arrives before this tab reaches the place its own send or
  select moved it to (`takePushedState`, `public/scripts/metadata-store.js`).
- Opening a chat: `takeOpenedChat` wires each part's answer by hand; a part that asks for something takes its answer,
  so nothing is wired twice.
- `src/` imports `public/scripts/hash-utils.js`; code both sides use belongs in a shared package.
- The codebase is ~260k lines against the 30k goal (not a hard budget); the issues here share one cause, no coherent
  architecture under the upstream-derived page. A top-down rewrite: the architecture first, then each area rebuilt into
  it, its old code deleted in the same change. Direction, not settled detail: the extension-points design,
  `docs/design/modules.md` at 362049b6f.
- Solid migration: the prompt manager's list, footer and ordering controls next. Global prompt boxes keep textarea
  reads/writes, and character info keeps hidden textareas, as compatibility boundaries.
- Overview updates slowing with scroll wait for the store watch, in the new architecture (direction, not settled
  detail: `docs/design/modules.md` at 362049b6f).
- Accounts, redesigned, not ported, in the new architecture (direction, not settled detail: `docs/design/modules.md`
  at 362049b6f).
- Store integrity: `core/engine` has background scrubbing and backups (716be8d3d); still missing are restore, repair of
  a damaged block on read, a blob store with content hashes, pins and per-account charges, and all of it in the app's
  engine (`engine/`).
- Request timing built into the architecture, no per-endpoint code: each step's time (store reads, queue waits, engine
  calls, each part of an answer) and the size of the answer and its large parts, taken from the one serialization the
  answer needs anyway, never an extra pass; the total covers the whole request. Always measured, sent as Server-Timing
  only when the request asks (a few hundred bytes is a large share of a typical answer). 5d07efc1c (reverted) did it by
  hand for two chat endpoints.
- Fold in the SillyTavern-CharacterLibrary extension, without its custom protocol: first an inventory of everything it
  does, from its code, as input to the architecture, then built from its libraries.

## Upstream

- Upstream staging reviewed through `0a85854ee` ([ledger](upstream/2026-11-18-staging.md)); pending, not offered again:
  - From `09715ac74` into the settings redesign: atomic endpoint/key/model changes, endpoint-bound credentials,
    redaction of echoed credentials.
  - Saved text rules preserve the original stored text on Continue when a rule only changes the prompt (`e2bd69112`).
  - When rebuilding removed features, keep upstream's fixes: late TTS readiness (`34c64d4ec`), ElevenLabs v4
    (`7f5b14760`), muted VN sprites (`d54404a3d`), llama.cpp embedding model selection (`a3dbc3858`), vector label
    association (`d4c16a106`), regex with no open chat (`44de27b9d`), NanoGPT image URL/error responses (`94b97b7c9`).

## Settings

- Settings redesign (`docs/design/settings.md`), still to decide: each feature `3c14df094` removed (regex scripts,
  quick replies, Data Bank, expressions, TTS, image generation, vectors, translate, memory); the command palette
  covering every action and setting, built on interact's keybinds and list (today it lists commands only).
- Settings have no owner: `applySettings` copies them into globals and the DOM, kept in step by hand; the settings
  model replaces it.
- Level slider (`packages/areas/settings/page/LevelSlider.tsx`): labels and counts read run together
  ("DefaultPreset93User…"), no spacing.
- Text completion context size is used only with "derive context size" from a backend reporting `n_ctx`, and is
  written into the preset's `max_length`. It is a fact of each model, read for the connected model, not a setting.
- The frontend still has `main_api`.
- Backgrounds: `__transparent`, `_black`, `_white` are named weirdly; `__transparent` is an odd size and square in the
  grid; backgrounds are part of the theme.
- Message styling per thing, cascading through the same levels as settings and looks, in place of dialogue colorizing.

## UX

- The whole app's UX from first principles: fewer settings, settings next to what they act on; one consistent UI
  (prior art: ~/git/cyoa, ~/git/pteraworld/src/games); too many affordances. Every area held to UX
  principles as a whole, not a list: no unnecessary mouse travel, clicks or steps, no clutter, nothing to memorize, no
  condescending wording. One area at a time, after worldbuilding.
- UI consistency: every piece (the swipe list most of all) is built its own way; one component library (interact) and
  one design system. The expanded editor is a modal; a sidebar drawer is unacceptable.
- All UI text uses the normal names apps use. Text written under the old "clear to a layperson" rule reads as if the
  user were a toddler; rewrite every such label, hint and message.
- Clipping stays optional: what's behind a drawer is hidden only with a fully transparent background, as the user's
  choice.
- Touch: swipe gestures and swipe menus; the swipe picker trigger is too small on phones; swiping to change the
  character management page doesn't work. No long press. Left/right on the marking menu are previous/next.
- Context menu mnemonics: underline each action's access letter; that letter chooses it.
- Search: filter pills; keyboard use; `"a b c"` vs `name:"a b c"`; repeated searches cached (LRU).
- Search history in every search box: Up/Down and a dropdown on focus, each entry deletable; saved searches and the
  character list's saved views are one thing, in every box; a screen to manage it all. Each message's swipes have
  their own history, a card's greetings one apart from any chat's first message. Built on interact's new core.
  Undecided: recorded on Enter or on acting on a result, a repeat moves to the top, no limit, kept with the account,
  recording can be paused.
- Arbitrary layout instead of movingUI: any action can be given a control (button, shortcut, gesture, placement). The
  mode is gone (4584007ab), what it saved is kept; its CSS (`body.movingUI`, `.drag-grabber`) is left over.
- `TYPE.movingUiPreset` (31) and `movingUiLayout` (33) in `src/library-codes.js` are read by nothing: conversion
  leftovers to delete (retire the codes, never reuse them).
- Branch navigation goes; better bookmark navigation needs its own design. `extra.branches` is still written
  (`public/scripts/bookmarks.js`).
- Tree editing UI (insert, cut, delete; branch or in place); real deletion in the tree. Cut in both variants; only
  cutting from this path, copying what's shared, exists.
- Character management: names have no line cap; arrow buttons shift as position numbers change width; rename from a
  pen icon or double click on the name; closing and reopening loses scroll position; on refresh it shows character
  management instead of an open chat; favoriting is slow to show and reload restores the favorite pill.
- What should be a tab: settings, the character list, character info, editors, the swipe viewer, dialogs?
- The menu and the command palette offer different actions (Help in both, others in one); both are views of one set.
- Messages: the edit bar is a separate UI, its buttons unlike the app's; buttons small and inconsistently sized; send
  buttons sit apart from the burger menu beside them. `<details>` doesn't stop click-to-edit.
- Next page scrolls to the top, previous page to the bottom (only when already at the edge).
- Toasts with a details popup; copying could say so. Generation errors (e.g. llama.cpp not running) aren't shown.
- Batch management of most things.
- Firefox: top-bar drawers don't slide in. iOS desktop with the bar on top: an open sidebar covers the chat's edge.
  Page blur (switching app on a phone) closes character info.
- Smaller thumbnails (e.g. 75% WebP). Avatar missing in character info while shown in management and chat.
- Tooltips starting with "[character]"; long tags need tooltips; favorite star clips into the card border.
- The "More..." `<select>` and the button rows everywhere. The fullscreen loading thing is a popup, not fullscreen.
- Links to ST docs become internal docs. The hotkey list isn't checked against the real handlers; no rebinding.
- Distinct default colors for {{user}} / {{char}} / {{group}}. `.macro_preview_content` has its own max-height instead
  of the drawer's scrollbar.
- The character list's creator-notes prefix is 0 (`LIST_CREATOR_NOTES_CHARS`) until list cards get a max width or a
  length is chosen.
- Character list folders: a folder tile shows its count visibly (today only in its aria-label); tiles hiding every
  entry's extras need revisiting. The engine keeps no count of closed folders and no per-tag count; keep both like
  other indexes.
- Tags on bookmarks, messages, greetings. Favorite tags, not a binary favorite (prior art: e-hentai). The tag manager
  is awkward and out of the way. Banning tags, authors etc. per user; local vs exported tags.
- Browse chats by latest message. Chat/bookmark tagging; cross-character chat search. Export from an arbitrary message.
- Slowness: favoriting freezes the UI thread; invalidating a search and opening a card stall it; switching character
  sometimes takes very long.
- Startup steps not needed, let alone in series; a service worker. A reload's requests: every number above 1 is
  explicitly carved out.
- Zero friction for everyone, including browsing cards. Install, and update, as fast as possible without losing
  functionality (`docs/design/install-and-update.md`).

## Chats, greetings, characters

- New character creates a blank character on the server at once, so nothing on the page stands in for one that doesn't
  exist yet (today: `menu_type === 'create'`).
- Jump to a swipe / show a greeting in the chat, in the swipe list and outside it.
- Greetings: an in-chat greeting equal to a card greeting links back to it (editing the card's updates the chat; an
  edit in the chat can be applied to the card); editing an in-chat greeting twice with no message after it doesn't
  keep the first edit as a separate swipe; its arrows step through the card's greetings, skipping edits. Optionally
  when each was edited, maybe its history (needs design); creation dates exist (9843496a1). Greeting taglines; where
  stored is undecided.
- Macros in character info resolve against the wrong character: the create form's scope is empty (`{{char}}` has no
  character); the macro preview uses the open chat's scope for any card. The scope is the card being edited; an
  unsaved card's request carries its name.
- Example messages: the input needs its redesign; server side, rendered and edited like a message, one turn at a time;
  newlines are normal markdown.
- Group chats: one-at-a-time answering is slow and awkward; the narrator approach hides who speaks. Group chats fully
  unified with regular chats.
- A session on another device on an earlier message mustn't break; fix the desync.
- Open a chat as one action: no writes on viewing, no page tokenizing, no 404 loop on never-chatted characters.
- Itemizations: each reply stores its whole entry (`recordItemization`); identical configs stored once, by reference.
  Send, generate, select/swipe, bookmark/fork, delete/new chat each one action; `ensureFirstMessageRow` shouldn't be
  needed. Chat metadata per key. Token counts from the store.
- Persona per path (a persona locked to a chat no longer makes sense). Quiet prompt drop.
- Multiplayer chats (a mutex is a fine compromise).
- A {{char}} mention could bring in that character's definitions.
- Lorebook actions per entry and per field; rename as one server action. Rename character plus group membership as
  actions.
- Mad libs / multiple-choice greetings, more generic.

## Editor

- One editor component for every area and every text field that goes into the prompt (`docs/design/editor.md`); three
  today: the chat text editor (`public/scripts/chat-text/`), worldbuilding's CodeMirror
  (`packages/areas/worldbuilding/page/Text.tsx`), the swipe list's textareas.
- Lists, code blocks, tables and rules aren't drawn as chat's elements; each needs a decision on what of chat's look
  the editor takes, since their elements bring layout the written text already shows.
- Editor bugs: cursor sometimes on the wrong line; Shift+Home sometimes selects to the next line's start; the message
  editor sometimes scrolls; Ctrl+I on italics turns them bold; undo/redo and Ctrl+Left/Right unlike the browser;
  Shift+Delete clears the field; `<img>` broken; thinking blocks lose their block after a re-render; macro
  highlighting inconsistent and autocomplete unstyled; cursor color; space reserved for the toolbar; beginning an edit
  scrolls to the middle. CodeMirror shows comments as the HTML preview under the markup. The WYSIWYG editor needs a
  UX pass.
- Unsaved edits: dirty behavior needs design.
- A view derived from a text (any transform shown instead of or beside it, e.g. a translation) is derived from that
  exact text, so an edit means it no longer applies; the screen says what is shown and offers the text itself;
  changing what the model receives is an edit. Never a second stored copy (upstream's `display_text`).
- Text rules: find-and-replace presets and the regex extension as one feature (saved rules applied to editor text on
  demand, or automatically to replies, the prompt or the display), with a preview keeping its sample text per rule
  set. Not designed: the user must be consulted before deciding how it works. "Find-and-replace and its presets" is
  not how users think of it; first find out when they'd need find and replace, what edits they'd make to a message,
  what bad card formats they'd patch, regex for display (e.g. a statblock as rich HTML, though scripting may do that
  better). Imported regex presets are presets stating `regex/*` settings nothing reads.
- LLM rewrite actions (tense, proofreading, person) with an inline diff.

## Worldbuilding and lore

- Worldbuilding's preview screen (`docs/design/worldbuilding.md`, Screens): it should have shipped with the page.
- "Lorebook entries used for this reply" redesigned with worldbuilding; activation records and per-message trigger
  highlighting. A mark of a reply other than the latest has no control on the Look screen (`docs/design/name-styles.md`,
  Open questions).
- A card's own book's name isn't editable on its page (`WorldPage.tsx`); rename where shown is done for worlds.
- A card's own book is reached only from its character, never listed among worlds.
- Ordering global lorebooks needs a real order, not a leading-space hack.
- Card `enabled` vs ST `disable` on import; a book saying 19 entries but rendering none.
- Chat ↔ lorebook reverse map. Import lorebooks from a folder like cards.
- Per-branch lorebook entries; conditional entries (if...then); "scan depth cannot exceed 1000" (`MAX_SCAN_DEPTH`);
  triggers and scan depth hidden on constant entries.
- State beyond layer 1 (time, meters, items, crafting, rollback, per-character histories, a composed turn pipeline,
  consistency agents). State values can be defined by rules over other state values (a schedule: "evenings: in the
  Tankard"); nothing about time or place is built into the state layer, worldbuilding views or activation.
- Per-card scripted tools, sandboxed.
- Guided Generations existing implies missing core functionality. Capability parity with other frontends (Marinara
  Engine's Noodle, Talemate).

## Other

- External media: replace `forbid_external_media` and its per-chat allow. Nothing external is fetched without the
  user's action, not even once on import; shared content (cards, worlds, their looks' fonts and pictures) carries its
  own files by hash; anything else external waits in place and loads by a remembered decision per source.
- Best-in-class logging: short, structured, nothing dumped; an ordinary action, a single update especially, logs
  nothing on success.
- The occlusion engine (`packages/occlusion/src/paint.ts`) models CSS painting by intuition; ask the browser
  (`document.elementsFromPoint`) instead of imitating it, or the engine goes.
- `LibraryEngine.query` is unreadable.
- Tokenizer leftovers: opt-in hosted count endpoints, request-time alias lookup, unresearched model families.
- Rename the app to Icarus. Tentative icon: `~/icarust.svg` (not final, looks a little off).
- High-quality passes over the docs, the UX and the in-app help.
- Native apps.
- Cloud sync.
- Card image formats: WebP/JPEG cards import and are kept, but export writes only PNG (no WebP/JPEG writer in
  `src/character-card-parser.js`), and a WebP/JPEG avatar exports PNG bytes under its own extension and Content-Type.
  No AVIF/GIF cards, no CharX export. Check whether other tools read the `PNGC` chunk WebP/JPEG cards use.
- Budget tracking, management, enforcement (money).
- Encryption at rest (opt-in) in the app; `core/engine` has it (716be8d3d). A CLI for the engine and one for the app.
- Auto-install and management of llama.cpp / koboldcpp / ollama and models (optionally TTS and image gen).

## Tests

- The test suite's run time: under a minute, ideally under 15 s.
- Tests simulating packet loss, slow connections, high latency.
- `typecheck:dangling-refs` is not a clean gate: its legacy-wide configuration emits thousands of diagnostics
  (unresolved `/ui/entry.js` types, incompatible server/compiler options); the package-level strict checks pass.
- E2E flaky or failing: `CharacterListSync`, `ReasoningRerender`, `AutoFixMarkdownRemoval`, `GenerationStop`,
  `TagRestore`; server `chats-import`.
- `MacroValuesFromServer` "shows a character mention's creator notes…": the hover card never opens (failed 8-9 of 10
  alone; recheck after 440074f8b).
- `RawActionSendRequestLog` UI cases time out on clicks (a URL autocomplete covers the connect button), more with 4+
  workers: the e2e setup leaves state between tests or races the page.
