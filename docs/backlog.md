# Backlog

- Upstream staging reviewed through `0a85854ee` on 2026-11-18: [integration ledger](upstream/2026-11-18-staging.md). The ancestry merge includes selected ports; the following work is still pending and won't reappear in future upstream merges:
  - Carry the useful Custom provider/Profile requirements from `09715ac74` into the settings redesign: atomic endpoint/key/model changes, endpoint-bound credentials and redaction of echoed credentials. No extension registry is restored by this merge.
  - Saved text rules must preserve original stored text on Continue when a rule only changes the prompt (`e2bd69112`). When rebuilding the removed features, retain the upstream fixes for late TTS readiness (`34c64d4ec`), ElevenLabs v4 models (`7f5b14760`), muted VN sprites (`d54404a3d`), llama.cpp embedding model selection (`a3dbc3858`), vector label association (`d4c16a106`), regex with no open chat (`44de27b9d`), and NanoGPT image URL/error responses (`94b97b7c9`).

- Context menu keyboard mnemonics: underline the access letter in each action and let that letter choose the action while the menu is open.

- Solid migration: prompt-manager list, footer and ordering controls next. Prompt editing, inspection and confirmations now use composed native Solid dialogs and data drafts; macro previews share a loading/error surface. The obsolete standalone preview handler and prompt editor/Select2 scaffolding are removed. Shared expanded editors now compose Solid layers/native dialogs and owned widgets; chat overrides keep local data drafts and reject results after a chat change. Global prompt boxes now use shared Solid value/edit state and owned widget hosts, with textarea reads/writes retained as a settings compatibility boundary. The obsolete generic tag renderer and delegated removal path are removed. Character tags and the nine character text fields now use data snapshots, composed controls and owned reader/editor lifecycles; tag manager, import, maintenance and delete dialogs use native Solid surfaces. Hidden character textareas remain a form/export compatibility boundary. Help renders registry data and searches translated content in Solid; Alternatives owns reader/editor hosts, immutable paint requests and widget disposal. Group settings, tags, chat-lore and media preferences, draft creation, avatar crop/confirmation dialogs, and missing-member reports use Solid composition and data intents. Character-list actions, bulk controls and dialogs, and group search/tag controls also use Solid and data intents; all preset and formatting-template selectors use server actions and Solid controls, with their native-select observers and management handlers removed.

- E2E: `TagNamesFromServer`'s `/random` used-tag suggestion check fails even when run alone (2026-11-20); no suggestion menu appears after Ctrl+Space. The group tag lookup and assignment checks pass.

- `typecheck:dangling-refs` is not a clean validation gate: its legacy-wide configuration emits thousands of diagnostics, including unresolved `/ui/entry.js` types and incompatible server/compiler options (2026-11-20). The package-level strict checks pass; reconcile this configuration before treating it as a repository-wide gate.

- The whole app's UX, from first principles: fewer settings, settings next to what they act on; one consistent UI (prior art: ~/git/lee-app, ~/git/cyoa, ~/git/pteraworld/src/games); too many affordances. Every area held to UX principles as a whole, not to a list; among them, no unnecessary mouse travel, clicks or steps, no clutter, nothing to memorise, no condescending wording. One area at a time, each to the owner, after worldbuilding.
- Clipping stays optional: what's behind a drawer is hidden only with a fully transparent background, and then as the user's choice ("it. fucking. shouldnt. without. a fucking. fully. transparent. background. and even then it should be user's choice", owner, 2026-10-25T10:02:51).
- Touch: swipe gestures and swipe menus; the swipe picker trigger is too small on phones; swiping to change the character management page doesn't work. No long press: "long press is garbage ux" (owner, 2026-10-29T06:23:45). Left and right on the marking menu are previous and next: "left and right on the marking menu is fucking next/prev" (06:28:12).
- Greeting and swipe alternatives: an edited greeting keeps its place; duplicates follow their origin; not getting lost among 10-100 edits; re-parenting. Jump to a swipe / show a greeting in the chat, in the modal and outside it.
- Search: filter pills; keyboard use; `"a b c"` vs `name:"a b c"`; repeated searches cached (LRU).
- Search history, for every search box (owner, 2026-11-16): Up/Down in the box and a dropdown on focus bring past searches back, each deletable; saved searches and the character list's saved views are one thing, available in every search box; a screen to manage it all. Each message's alternatives have their own history, and a card's greetings a history separate from any chat's first message ("obviously separate because they can diverge"); every other search box one history. Built on interact's new core once it exists. Proposed, not yet answered: recorded on Enter or on acting on a result, a repeat moves to the top, no limit, kept with the account, recording can be paused.
- Startup steps not needed, let alone in series; a service worker. Switching character sometimes takes very long. A reload's requests: "ideally every number >1 is explicitly carved out" (owner, 2026-09-16T18:04:12).
- External media: replace `forbid_external_media` (`public/scripts/power-user.js:351`) and its per-chat allow (`public/scripts/chats.js:838-849`). Nothing external is fetched without the user's action, not even once on import (that still tracks, as email shows); shared content (cards, worlds, their looks' fonts and pictures) carries its own files by hash; anything else external waits in place and loads by a decision per source, remembered.
- Tests simulating packet loss, slow connections, high latency.
- The test suite's run time: "ideally it's <1min if not <15s" (owner, 2026-09-25T19:56:40).
- `MacroValuesFromServer` "a character mention's card shows its creator's notes…": the hover card never opens (fails 8-9 of 10 alone, at 3631ee43a and after).
- Library pushes still only say that something changed, and the page pulls: a character or group change (`data: {}`) makes it read `/api/characters/changes` (and `/api/characters/batch` for a held one); `groups-changed`, `tags-changed` and `views-changed` re-read too; actions that change characters call `getCharacters()` after their own request (a fav toggle is four requests); a held character's re-read reselects it, rebuilding the open editor after every save (`character-list.js` `selectCharacterByAvatar`). The push carries what changed; an action's answer carries what it changed. "reprinting the list is prohibitively expensive i.e. wrong" (owner, 2026-09-22T16:19:05).
- A chat state push for another tab's change is dropped when it arrives before this tab has taken the place its own send or select moved it to (`takePushedState`, `public/scripts/metadata-store.js`), so the tab keeps the state without that change until the next push.
- e2e flaky or failing at staging and after bc5600614: `SearchIndexUpdated`, `DrawerEditLock` (the same test every run), `ReasoningSurvivesRerender`, `AutoFixMarkdownGone`, `GenerationStop`, `TagRestoreKeepsAssignments`; server `chats-import`, `chats-save`, `chats-save-compat`.
- Typing `/` into the chat box's editor shrinks `.cm-scroller` for ~100ms (32px to 29px; 1px at staging), so the send form shifts and the slash command list placed in that window overlaps the editor by 3px until the next placement; `ChatBoxLiveEditor` "the slash command suggestions show above the editor" fails 5 of 6 since boot got faster without extensions.
- `RawActionSendRequestLog` UI cases time out on clicks (a URL autocomplete covers the connect button), more with 4+ workers: the e2e setup leaves state between tests or races the page.
- The character list's creator-notes prefix is 0 (`LIST_CREATOR_NOTES_CHARS`, `public/scripts/hash-utils.js`) until the list cards get a maximum width or the owner gives a length.
- Smaller thumbnails (e.g. 75% WebP).
- Tags on bookmarks, messages, greetings. Favourite tags, not a binary favourite (e-hentai's model as prior art). The tag manager is awkward and out of the way.
- A {{char}} mention could bring in that character's definitions.
- Guided Generations existing implies missing core functionality.
- Backgrounds: `__transparent`, `_black`, `_white` named weirdly; `__transparent` odd size and square in the grid; backgrounds part of the theme, on the cascade.
- A session on another device on an earlier message mustn't break; fix the desync.
- Page blur (switching app on a phone) closes character info.
- The chat box and reasoning editors sit outside chat's text classes (`public/scripts/chat-live-editor.js:60`), so chat's rules (`.mes_text blockquote`, `.mes_reasoning em`, ...) don't reach them; only the quote color is copied, as a second list (`public/style.css:7343-7358`). Putting the class on them draws its box too (`.mes_reasoning`'s border and padding, `public/style.css:460-469`; `.mes_text`'s line height and weight, `:1581-1594`), and code finds the rendered block by that class (`public/scripts/reasoning.js:1264`). Decided: one class for message text's styles, separate from the box (`docs/design/editor.md`).
- The editor is for every text field that goes into the prompt (`docs/design/editor.md`); today the live editor covers card fields, message, reasoning and chat box edits only.
- Live editor: lists, code blocks, tables and rules aren't drawn as chat's elements; their elements bring layout (bullets, indentation, cells) that the written text already shows, so each needs a decision on what of chat's look the editor takes.
- Live editor: the cursor sometimes goes onto the wrong line; Shift+Home sometimes selects to the start of the next line; the editor for messages sometimes scrolls; find and replace and its presets are bad.
- A view of a text derived from it (any transform of a message or field, shown instead of or beside it) is derived from that exact text, so an edit means it no longer applies; the screen says what is shown and offers the text itself; changing what the model receives is an edit. Never a second stored copy, as upstream's `display_text` / `reasoning_display_text` are (read on import only).
- `docs/design/chat-names.md` contradicts the owner's definition quoted at its top (a chat is its last message; no checkpoint vs chat; bookmarks replaced the current chat): it makes a name the chat id (display text as identity) and brings back a per-session "conversation" with a stored name. Redo against the definition; nothing new is built on it.
- Install as fast as possible without losing functionality; updating too.
- Zero friction for everyone, including browsing cards.
- Character list, folders as entries (owner, 2026-11-16): a folder tile shows its count somewhere ("should show somewhere yeah"); tiles hiding every entry's extras (counts, group sizes) "sounds weird" and needs revisiting. The engine keeps no count of closed folders (the list total is approximate past 20,000 matching folders) and no per-tag count; the owner asks why not: keep both counts in the engine like other indexes.
- Fold in the SillyTavern-CharacterLibrary extension, without the owner's custom protocol (owner, 2026-11-16, "for after weekly reset"). Tied to the state model rework (`docs/design/state-model.md`): it does more than a character library, so first an inventory of everything it does, from its code, as input to the model, then built as a module on the new core rather than ported to today's page.
- Budget tracking, management, enforcement (money).
- Capability parity with other frontends (Marinara Engine's Noodle, Talemate).
- Accounts, redesigned after the state model, not ported (`docs/design/state-model.md`, "Accounts: one store, a home node each"): an account is an identity (login, password, sessions renewed by any request and expiring after inactivity), a home node in the shared store, the scopes its capabilities get, and its quotas; an admin is the ceiling on what an account can be granted; settings snapshots become settings history. Upstream's per-user folders are, in the owner's view, a leftover of its file-as-database era. No earlier accounts migration item was in this file; the bullets under "Accounts" in `decisions-2026-11-14.md` were the only record.
- Store integrity in the engine: background scrubbing, page-level backup and restore, and repair of a damaged block on read are missing (`docs/design/state-model.md`, "Store integrity"); a blob store with content hashes, pins and per-account charges doesn't exist in the engine.

## From the 10-03 backlog and the 10-12 / 10-16 lists (`.plans/2026-10-03-backlog.md` in `~/sillytavern-harness-backup-2026-10-17.tgz`)

Not checked one by one against the current code. Left out: the SQLite storage redesign, the migration-removal steps and the tags-consolidated plan, whose code (`character-metadata-db.js`, `sqlite-engine.js`, `src/migrations`) no longer exists since the engine.

Thin client and compat
- Send's silent failure: a failed append only reaches the console.
- Open a chat as one action: no writes on viewing, no page tokenizing, no 404 loop on never-chatted characters.
- Lorebook actions per entry and per field; rename as one server action. Rename character plus group membership as actions.
- Itemized prompts recorded by the server. Each reply's itemization stores its whole entry (`recordItemization`, `src/chat-engine.js:2025`); identical configs are stored once, by reference: "obviously compress identical configs by only storing a reference" (owner, 2026-09-12T05:44:04). Send, generate, select/swipe, bookmark/fork, delete/new chat each one action; `ensureOpeningRow` shouldn't be needed. Chat metadata per key. Token counts from the store.
- The frontend still has `main_api`.
- Persona per path ("'persona locked to chat' no longer makes sense"). Quiet prompt drop. Example messages server side and their UI (rendered, edited like a message, one turn at a time).
- Upstream data import (chats, group chats, IDB itemizations through a chat-file → bookmark map). The chat import route drops each message's other versions.
- Tokenizer leftovers: opt-in hosted count endpoints, request-time alias lookup, unresearched model families.
- Missing avatar in character info while it shows in management and chat.

Drawers / UI
- Firefox: top-bar drawers don't slide in and don't cut the chat.
- Renaming a lorebook re-renders the whole world info drawer.
- Greeting delete in the character info panel.
- `.macro_preview_content` has its own 90dvh max-height instead of the drawer's scrollbar.
- Distinct default colors for {{user}} / {{char}} / other macros.
- The "More..." `<select>` and the button rows everywhere.
- The fullscreen loading thing is a popup, not fullscreen.
- Links to ST docs should be internal docs.
- The hotkey list isn't checked against the real handlers; no rebinding, no palette.
- jQuery UI tab leftovers (`#extensions_settings_tabs`, dead tab CSS).
- iOS desktop with the bar on top: the chat stays full width and an open sidebar covers its edge.
- Plain-language pass over all UI text.
- Tree editing UI (insert, cut, delete, branch or in place); real deletion in the tree. `/cut` comes in both variants ("the answer is both", owner, 2026-10-11T01:32:45); only cutting from this path, copying what's shared, exists (`cutFromPath`, `src/chat-engine.js:1514`).
- Branch navigation goes; better bookmark navigation needs its own design: "yeah drop this branch nav bs. if we need better bookmark nav, that needs explicit design" (owner, 2026-09-25T16:55:25). `extra.branches` is still written (`src/chat-engine.js:2506`, `public/scripts/bookmarks.js:267-269`).
- Greeting summaries / taglines ("think a tagline but for greetings", owner, 2026-09-19T22:37:17); where they're stored is not decided.
- Renaming a character from a pen icon / double click on the name, not the dropdown.
- Tooltips starting with "[character]"; long tags needing tooltips; favorite star clipping into the card border.
- Next page should scroll to the top, previous page to the bottom (only when already at the edge).
- Toasts with a details popup; copying could say so.
- Batch management of most things (e.g. quick replies), toggles for quick reply visibility.
- Arbitrary layout instead of movingUI: any action can be given a control (button, shortcut, gesture, placement). movingUI: "remove now, keep saved stuff i just don't want it poisoning the codebase" (owner, 2026-10-25T06:18:39).
- The client doesn't display generation errors (e.g. llama.cpp not running); the log spam around it.
- Can't export from an arbitrary message.
- Favoriting takes a while to update in the character list; reload force-restores the favorite pill.
- Closing and reopening character management loses its scroll position; on refresh it shows character management instead of an open chat.
- Formatting bar on the chat input overlaps quick replies / guided generations.

Editor
- Unsaved edits: "dirty behavior needs design, not sure if we're mid design on it" (owner, 2026-09-25T14:49:05).
- Cursor color; q quotes and blue color outside `.mes`; space reserved for the toolbar; beginning an edit scrolls to the middle; ul gaps.
- Ctrl+I on italics turns them bold; undo/redo, Ctrl+Left/Right not like the browser; Shift+Delete clears the field.
- Paste defaults to HTML (should be text); the paste options UI.
- Macro highlighting inconsistent; macro autocomplete unstyled.
- `<img>` elements broken in the editor; thinking blocks losing their block after a re-render.
- Example messages' markdown treats newlines as normal markdown.
- LLM rewrite actions (tense, proofreading, person) with an inline diff.

Lorebook / world
- Worldbuilding tool instead of a lorebook editor; activation records and per-message trigger highlighting (replacing WorldInfoInfo).
- Card `enabled` vs ST `disable` on import; a book saying 19 entries but rendering none.
- Chat ↔ lorebook reverse map. Import lorebooks from a folder like cards.
- Per-branch lorebook entries; conditional entries (if...then); "scan depth cannot exceed 1000"; triggers and scan depth hidden on constant entries.

State and other
- State layers beyond layer 1 (time, meters, items, crafting, rollback, per-character histories, a composed turn pipeline, consistency agents); author's notes are the wrong model; multiplayer chats ("mutex is a fine compromise", owner, 2026-09-29T05:10:21).
- State values can be defined by rules over other state values, not only set by events (a schedule is one case: "evenings: in the Tankard", where the time is itself just a value the world defines); things move in time and space. Nothing about time or place is built into the state layer, worldbuilding views (which lay out any ordered value as an axis) or activation (which reads the same state).
- Per-card scripted tools, sandboxed.
- Mad libs / multiple-choice greetings, more generic.
- Browse chats by latest message. Chat/bookmark tagging plus cross-character chat search.
- Banning tags, authors etc. per user; local vs exported tags.
- Encryption at rest (opt-in). A CLI for the engine and one for the app.
- Auto-install and management of llama.cpp / koboldcpp / ollama and models (optionally TTS and image gen).
- /sysgen not using the selected request formatting.
- Console noise: an ordinary action logs nothing on success ("specifically, single updates shouldn't log", owner, 2026-10-02T02:09:26).
- A browser test reaches aihorde.net.

## From the owner's 11-06 review

- The whole codebase: about 260k lines against the 30k goal (not a hard budget: "it's not a fucking hard budget idiot", owner, 2026-10-31T00:29:17), 480 test files, and the issues below share one cause, no coherent architecture under the upstream-derived page. A top-down rewrite: the architecture first (core and modules, the page shell on interact; `docs/design/modules.md` is a proposal the owner answered with "let's just do it", 2026-10-31T02:08, and parts of it are marked not decided), then each area rebuilt into it, its old code deleted in the same change.
- Opening a chat: `takeChatOpenAnswer` wires each part's answer by hand; a part that asks for something also takes its answer, so nothing is wired twice.
- Character management: names have no line cap; the arrow buttons shift as the position numbers change width.
- Messages: the edit bar is a separate UI with its own controls; buttons are small and inconsistently sized; the send buttons sit in a different element from the burger menu beside them. The WYSIWYG editor's UI needs a UX pass. `<details>` doesn't stop click-to-edit. CodeMirror shows comments as the HTML preview under the markup.
- UI consistency: every piece (the greetings/alternatives modal most of all) is built its own way; one component library (interact) and one design system. The expanded editor is a modal, not a sidebar drawer: "bring the modal back, sidebar drawer is unacceptable" (owner, 2026-10-02T00:59:40).
- Macros in character info resolve against the wrong character. In the create form the editors' scope is empty
  (`public/script.js:1267`, `menu_type === 'create' ? {}`), so `{{char}}` has no character. The macro preview button
  (`public/scripts/chats.js:1578`) uses the open chat's scope for any card, so it shows the open chat's character, not
  the card being edited. The scope is the card being edited; an unsaved card's request carries its name.
- One editor component, used by every area: there are three today, the live editor in the old page
  (`public/scripts/live-editor/`), worldbuilding's own CodeMirror (`packages/areas/worldbuilding/page/Text.tsx`) and the
  alternatives viewer's textareas (`packages/areas/alternatives/page/Alternatives.tsx`); `docs/design/alternatives.md`
  says only "an editor for the greeting being edited". "we need a consistent component" (owner, 2026-11-11).
- New character creates a blank character on the server straight away, so nothing on the page stands in for a character
  that doesn't exist yet ("weren't we supposed to change 'new character' to create a blank character immediately to
  eliminate all the fucky bugs related to fake new charcters", owner, 2026-11-11). Not found in earlier docs.
- Card greetings: optionally keep when each was created and edited, maybe its history; needs design (owner, 2026-11-11).
- Settings, fully redesigned from first principles (`docs/design/settings-reorganization.md` regroups the existing
  fields and doesn't count as that). Among what it decides: connection profiles (the connection-manager extension went
  in `3c14df094`; stored profiles are still read, with nothing using them), presets, and each feature that commit
  removed: regex scripts, quick replies, Data Bank, expressions, TTS, image generation, vectors, translate, memory.
  With it, a good command palette over every action and setting, built on interact's keybinds and list.
- Greetings:
  - An in-chat greeting equal to a card greeting links back to it (the other direction of "go"), so editing the card's updates the chat, and an edit in the chat can be applied to the card.
  - Editing a greeting in the chat twice with no message after it doesn't keep the first edit as a separate alternative.
  - Arrows on an in-chat greeting step through the card's greetings, skipping edits.
- Example messages: the input needs its redesign.
- Slowness and frozen UI: favouriting freezes the UI thread; invalidating a search and opening a card stall it.
- Trigger marks: a mark of a reply other than the latest is drawn by the mark's `earlierReply` state (the same style as the latest reply's unless set), and the Look screen has no control for that state yet; how it is shown there is not decided. "Lorebook entries used for this reply" is redesigned with worldbuilding.
- Worldbuilding: a place to try text against the worlds, so the user can see how they trigger. The user types text and/or one or more messages, kept persistently, and it shows which entries would come up and what brought each up, drawn with their looks. No design doc or earlier session records it; it is part of the worldbuilding redesign (owner, 2026-11-11).
- Text completion context size: the model's context is used only with "derive context size" on, only from a backend that answers with `default_generation_settings.n_ctx`, and it is written into the preset's stored `max_length` with a toast (`public/scripts/textgen-settings.js:486-519`). Context size is a fact of each model (`docs/design/settings-reorganization.md:55`), read for the connected model, not a stored setting.
- The level slider (`packages/areas/settings/page/LevelSlider.tsx`) reads as "DefaultPreset93User9GroupCharacter": its labels and counts have no spacing, the levels have no colors, and its range starts at default..user instead of covering every level. Its other differences from the design are listed in `docs/design/settings-reorganization.md` ("Levels: the level slider"). Part of the settings redesign.
- Group chats: characters answering one at a time is slow and awkward; the narrator approach makes it hard to see who speaks, with no pictures. A group chat model that's good at both. "ideally need full unification of group chats with regular chats" (owner, 2026-09-15T15:16:27).
- Message styling per thing, cascading (character, group, chat, user, device) through the same levels as settings and looks, in place of dialogue colorizing.
- A lorebook's name is edited where it's shown: the editor header's name is a field, committing it is the rename (one request, `/rename`'s answer), and the rename button goes, for every book; on a card's own book it renames the card's book. Owner approved 2026-11-08.
- Ordering global lorebooks needs a real order, not a leading-space hack.
- Every lorebook converted from a card's embedded one is removed, whatever edits it has since ("EVERY lorebook that was converted from an embedded one MUST go IRREGARDLESS of edits", owner, 2026-11-10). A card's own book is reached only from its character, never listed among worlds.
- Shared code lives in the page's folder: `src/library-engine.js` imports `public/scripts/hash-utils.js`. Code both sides use belongs in a shared package.
- `LibraryEngine.query` is unreadable.
- Logging: "[Macro] Warning: Parsing errors detected" logs the whole prompt, thousands of lines. Best-in-class logging: short, structured, nothing dumped.
- Settings have no owner: `applySettings` (`public/script.js:6826`) copies them into dozens of globals and the DOM, kept roughly in step by hand, with a hash over a hand-built snapshot; `saveSettings`/`saveSettingsDebounced` (382 call sites) decide full or partial from the first argument's type (`readSettingsSaveArgs`, `:6972`), which also writes a global. The settings model and `settings-scopes.md` (one source per value, a cascade) replace all of it.
- The occlusion engine (`packages/occlusion/src/paint.ts`) models CSS painting by intuition: stacking contexts flattened to the nearest z-index, fixed/sticky always on top, any text or alpha > 0 painting the whole box, `visibility`/`opacity`/clipping ignored. The browser knows the real order (`document.elementsFromPoint`); it is asked, not imitated, or the engine goes.
- Find-and-replace presets and the regex extension are one feature (saved text rules applied to editor text on demand, or automatically to replies, the prompt or the display), designed from how users think of it, with a preview screen showing a rule's effect on real text before it's applied. The preview keeps its sample text, so the text typed or the messages picked are still there next time, per rule set. The owner: "'find-and-replace and its presets' are NOT how users think of this shit. also significant overlap with the regex extension which should also have a preview screen".
- Worldbuilding's preview screen (the line above: type text or pick messages and see which entries come up and why, and what the budget cut) keeps its sample text per world, so what was typed or picked is still there next time. The owner said it should have shipped with the page.
