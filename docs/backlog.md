# Backlog

## Architecture

- Replace `POST /api/ui/action` and `POST /api/ui/read` (`packages/server-ui`) with one HTTP endpoint per operation
  (`packages/README.md`).
- Worldbuilding job steps reach the tabs through store events (`worldbuildingJobStep`, `src/user-stores.js` to
  `src/ui-wiring.js`); there is no event bus: being told about a change is a store watch.
- Worldbuilding's `navigate` has a `named` destination resolving a world by its name for the old page; worlds are
  named by id.
- Worldbuilding relations still keep a fractional `position` (`relations::position_between`) and a radix tree over it;
  replace both with the ordered list (`docs/design/ordered-lists.md`, World relations).
- Chat names: a chat's name is its chat id (display text as identity), and a per-session "conversation" with a stored
  name came back. Redo against the owner's definition: "a chat can obviovusly be uniquely defined by its last message
  (and *optionally* that message's child swipes)" (2026-09-20), "in ours there should. be. no. checkpoint vs chat"
  (2026-09-27), upstream's current chat "doesn't fucking exist. bookmarks are what replaced them" (2026-10-03). Nothing
  new is built on today's names.
- Library pushes still only say that something changed, and the page pulls: a character or group change makes it read
  `/api/characters/changes` (and `/api/characters/batch` for a held one); `groups-changed`, `tags-changed` and
  `views-changed` re-read too; actions that change characters call `getCharacters()` after their own request (a fav
  toggle is four requests); a held character's re-read reselects it, rebuilding the open editor after every save. The
  push carries what changed; an action's answer carries what it changed. "reprinting the list is prohibitively
  expensive i.e. wrong" (owner, 2026-09-22).
- A chat state push for another tab's change is dropped when it arrives before this tab has taken the place its own
  send or select moved it to (`takePushedState`, `public/scripts/metadata-store.js`).
- Opening a chat: `takeChatOpenAnswer` wires each part's answer by hand; a part that asks for something also takes its
  answer, so nothing is wired twice.
- Shared code lives in the page's folder: `src/` imports `public/scripts/hash-utils.js`. Code both sides use belongs in
  a shared package.
- The whole codebase: about 260k lines against the 30k goal (not a hard budget: "it's not a fucking hard budget idiot",
  owner, 2026-10-31), and the issues here share one cause, no coherent architecture under the upstream-derived page. A
  top-down rewrite: the architecture first (`docs/design/state-model.md`; the page shell on interact), then each area
  rebuilt into it, its old code deleted in the same change.
- Solid migration: the prompt manager's list, footer and ordering controls next. Global prompt boxes keep textarea
  reads and writes, and character info keeps hidden textareas, as compatibility boundaries.
- Overview updates slowing with scroll wait for the state model's store watch.
- Accounts, redesigned after the state model, not ported (`docs/design/state-model.md`, Accounts).
- Store integrity in the engine: background scrubbing, page-level backup and restore, and repair of a damaged block on
  read are missing; there is no blob store with content hashes, pins and per-account charges.
- Fold in the SillyTavern-CharacterLibrary extension, without the owner's custom protocol (owner, 2026-11-16): first an
  inventory of everything it does, from its code, as input to the state model, then a module on the new core.

## Upstream

- Upstream staging reviewed through `0a85854ee` on 2026-11-18 ([integration ledger](upstream/2026-11-18-staging.md));
  pending, and not offered again by later merges:
  - Carry the useful Custom provider/Profile requirements from `09715ac74` into the settings redesign: atomic
    endpoint/key/model changes, endpoint-bound credentials and redaction of echoed credentials.
  - Saved text rules must preserve original stored text on Continue when a rule only changes the prompt (`e2bd69112`).
    When rebuilding the removed features, retain the upstream fixes for late TTS readiness (`34c64d4ec`), ElevenLabs
    v4 models (`7f5b14760`), muted VN sprites (`d54404a3d`), llama.cpp embedding model selection (`a3dbc3858`), vector
    label association (`d4c16a106`), regex with no open chat (`44de27b9d`), and NanoGPT image URL/error responses
    (`94b97b7c9`).
- Upstream data import (chats, group chats, IDB itemizations through a chat-file → bookmark map). The chat import route
  drops each message's other versions.

## Settings

- Settings, fully redesigned from first principles (`docs/design/settings.md` has the cascade and an inventory of
  today's problems). Among what it decides: connection profiles (stored profiles are still read, with nothing using
  them), presets, and each feature `3c14df094` removed: regex scripts, quick replies, Data Bank, expressions, TTS, image
  generation, vectors, translate, memory. With it, a command palette over every action and setting, built on
  interact's keybinds and list.
- Settings have no owner: `applySettings` copies them into globals and the DOM, kept roughly in step by hand. The
  settings model replaces it.
- The level slider (`packages/areas/settings/page/LevelSlider.tsx`) reads as "DefaultPreset93User9GroupCharacter":
  no spacing, no level colors. The code's levels are default, preset, user, group, character (no chat level; "User",
  not "You"); every field but a bundled one is written at user level whatever the top handle says; only AI Response
  Configuration has a slider; only group and character values get a stripe.
- Text completion context size is used only with "derive context size" on, from a backend that reports `n_ctx`, and
  is written into the preset's `max_length`. Context size is a fact of each model, read for the connected model, not a
  stored setting.
- The frontend still has `main_api`.
- Backgrounds: `__transparent`, `_black`, `_white` named weirdly; `__transparent` odd size and square in the grid;
  backgrounds part of the theme, on the cascade.
- Message styling per thing, cascading through the same levels as settings and looks, in place of dialogue colorizing.

## UX

- The whole app's UX, from first principles: fewer settings, settings next to what they act on; one consistent UI
  (prior art: ~/git/lee-app, ~/git/cyoa, ~/git/pteraworld/src/games); too many affordances. Every area held to UX
  principles as a whole, not to a list; among them, no unnecessary mouse travel, clicks or steps, no clutter, nothing
  to memorise, no condescending wording. One area at a time, each to the owner, after worldbuilding.
- UI consistency: every piece (the alternatives modal most of all) is built its own way; one component library
  (interact) and one design system. The expanded editor is a modal: "bring the modal back, sidebar drawer is
  unacceptable" (owner, 2026-10-02).
- All UI text uses normal names, the conventional ones apps use ("just normal names please just like the rest of the ui", owner, 11-14). Text written under the old project CLAUDE.md's "clear to a layperson" rule reads as if the user were a toddler; every such label, hint and message is rewritten to normal UI wording.
- Clipping stays optional: what's behind a drawer is hidden only with a fully transparent background, and then as the
  user's choice ("it. fucking. shouldnt. without. a fucking. fully. transparent. background. and even then it should
  be user's choice", owner, 2026-10-25).
- Touch: swipe gestures and swipe menus; the swipe picker trigger is too small on phones; swiping to change the
  character management page doesn't work. No long press: "long press is garbage ux" (owner, 2026-10-29). Left and right
  on the marking menu are previous and next.
- Context menu keyboard mnemonics: underline the access letter in each action and let that letter choose it.
- Search: filter pills; keyboard use; `"a b c"` vs `name:"a b c"`; repeated searches cached (LRU).
- Search history for every search box (owner, 2026-11-16): Up/Down and a dropdown on focus bring past searches back,
  each deletable; saved searches and the character list's saved views are one thing, in every search box; a screen to
  manage it all. Each message's alternatives have their own history, and a card's greetings one separate from any
  chat's first message. Built on interact's new core. Proposed, not answered: recorded on Enter or on acting on a
  result, a repeat moves to the top, no limit, kept with the account, recording can be paused.
- Arbitrary layout instead of movingUI: any action can be given a control (button, shortcut, gesture, placement).
  movingUI: "remove now, keep saved stuff i just don't want it poisoning the codebase" (owner, 2026-10-25).
- Branch navigation goes; better bookmark navigation needs its own design ("yeah drop this branch nav bs. if we need
  better bookmark nav, that needs explicit design", owner, 2026-09-25). `extra.branches` is still written.
- Tree editing UI (insert, cut, delete, branch or in place); real deletion in the tree. `/cut` comes in both variants
  ("the answer is both", owner, 2026-10-11); only cutting from this path, copying what's shared, exists.
- Character management: names have no line cap; the arrow buttons shift as the position numbers change width;
  renaming from a pen icon or double click on the name; closing and reopening loses its scroll position; on refresh it
  shows character management instead of an open chat; favoriting is slow to show and reload restores the favorite
  pill.
- Messages: the edit bar is a separate UI with its own controls; buttons are small and inconsistently sized; the send
  buttons sit apart from the burger menu beside them. `<details>` doesn't stop click-to-edit. The formatting bar on
  the chat input overlaps quick replies / guided generations.
- Next page should scroll to the top, previous page to the bottom (only when already at the edge).
- Toasts with a details popup; copying could say so. The client doesn't display generation errors (e.g. llama.cpp not
  running).
- Batch management of most things (e.g. quick replies), toggles for quick reply visibility.
- Firefox: top-bar drawers don't slide in and don't cut the chat. iOS desktop with the bar on top: the chat stays full
  width and an open sidebar covers its edge. Page blur (switching app on a phone) closes character info.
- Smaller thumbnails (e.g. 75% WebP). Missing avatar in character info while it shows in management and chat.
- Tooltips starting with "[character]"; long tags needing tooltips; favorite star clipping into the card border.
- The "More..." `<select>` and the button rows everywhere. The fullscreen loading thing is a popup, not fullscreen.
- Links to ST docs should be internal docs. The hotkey list isn't checked against the real handlers; no rebinding.
- Distinct default colors for {{user}} / {{char}} / other macros. `.macro_preview_content` has its own max-height
  instead of the drawer's scrollbar.
- The character list's creator-notes prefix is 0 (`LIST_CREATOR_NOTES_CHARS`) until the list cards get a maximum width
  or the owner gives a length.
- Character list, folders as entries (owner, 2026-11-16): a folder tile shows its count somewhere; tiles hiding every
  entry's extras "sounds weird" and needs revisiting. The engine keeps no count of closed folders and no per-tag count;
  keep both like other indexes.
- Tags on bookmarks, messages, greetings. Favourite tags, not a binary favourite (e-hentai's model as prior art). The
  tag manager is awkward and out of the way. Banning tags, authors etc. per user; local vs exported tags.
- Browse chats by latest message. Chat/bookmark tagging plus cross-character chat search. Can't export from an
  arbitrary message.
- Slowness and frozen UI: favouriting freezes the UI thread; invalidating a search and opening a card stall it.
  Switching character sometimes takes very long.
- Startup steps not needed, let alone in series; a service worker. A reload's requests: "ideally every number >1 is
  explicitly carved out" (owner, 2026-09-16).
- Zero friction for everyone, including browsing cards. Install as fast as possible without losing functionality;
  updating too (`docs/design/install-and-update.md`).

## Chats, greetings, characters

- New character creates a blank character on the server straight away, so nothing on the page stands in for a
  character that doesn't exist yet (owner, 2026-11-11).
- Jump to a swipe / show a greeting in the chat, in the alternatives list and outside it.
- Greetings: an in-chat greeting equal to a card greeting links back to it, so editing the card's updates the chat and
  an edit in the chat can be applied to the card; editing a greeting in the chat twice with no message after it
  doesn't keep the first edit as a separate alternative; arrows on an in-chat greeting step through the card's
  greetings, skipping edits. Optionally keep when each was created and edited, maybe its history (needs design).
  Greeting summaries / taglines ("think a tagline but for greetings", owner, 2026-09-19); where stored is not decided.
- Macros in character info resolve against the wrong character: in the create form the editors' scope is empty, so
  `{{char}}` has no character; the macro preview button uses the open chat's scope for any card. The scope is the card
  being edited; an unsaved card's request carries its name.
- Example messages: the input needs its redesign; server side, rendered and edited like a message, one turn at a time;
  their markdown treats newlines as normal markdown.
- Group chats: characters answering one at a time is slow and awkward; the narrator approach makes it hard to see who
  speaks. "ideally need full unification of group chats with regular chats" (owner, 2026-09-15).
- A session on another device on an earlier message mustn't break; fix the desync.
- Send's silent failure: a failed append only reaches the console.
- Open a chat as one action: no writes on viewing, no page tokenizing, no 404 loop on never-chatted characters.
- Itemized prompts recorded by the server: each reply's itemization stores its whole entry (`recordItemization`);
  "obviously compress identical configs by only storing a reference" (owner, 2026-09-12). Send, generate,
  select/swipe, bookmark/fork, delete/new chat each one action; `ensureOpeningRow` shouldn't be needed. Chat metadata
  per key. Token counts from the store.
- Persona per path ("'persona locked to chat' no longer makes sense"). Quiet prompt drop.
- Multiplayer chats ("mutex is a fine compromise", owner, 2026-09-29).
- A {{char}} mention could bring in that character's definitions.
- Lorebook actions per entry and per field; rename as one server action. Rename character plus group membership as
  actions.
- Greeting delete in the character info panel.
- Mad libs / multiple-choice greetings, more generic.
- /sysgen not using the selected request formatting.

## Editor

- One editor component for every area and every text field that goes into the prompt (`docs/design/editor.md`); there
  are three today: the chat text editor (`public/scripts/chat-text/`), worldbuilding's CodeMirror
  (`packages/areas/worldbuilding/page/Text.tsx`) and the alternatives list's textareas. "we need a consistent
  component" (owner, 2026-11-11).
- The chat box and reasoning editors sit outside chat's text classes, so chat's rules don't reach them. Decided: one
  class for message text's styles, separate from the box (`docs/design/editor.md`).
- Lists, code blocks, tables and rules aren't drawn as chat's elements; their elements bring layout the written text
  already shows, so each needs a decision on what of chat's look the editor takes.
- The cursor sometimes goes onto the wrong line; Shift+Home sometimes selects to the start of the next line; the editor
  for messages sometimes scrolls; Ctrl+I on italics turns them bold; undo/redo and Ctrl+Left/Right not like the
  browser; Shift+Delete clears the field; paste defaults to HTML (should be text); `<img>` broken; thinking blocks lose
  their block after a re-render; macro highlighting inconsistent and autocomplete unstyled; cursor color; space
  reserved for the toolbar; beginning an edit scrolls to the middle. CodeMirror shows comments as the HTML preview
  under the markup. The WYSIWYG editor's UI needs a UX pass.
- Unsaved edits: "dirty behavior needs design, not sure if we're mid design on it" (owner, 2026-09-25).
- A view of a text derived from it (any transform shown instead of or beside it) is derived from that exact text, so
  an edit means it no longer applies; the screen says what is shown and offers the text itself; changing what the
  model receives is an edit. Never a second stored copy, as upstream's `display_text` is.
- Text rules: find-and-replace presets and the regex extension are one feature (saved text rules applied to editor
  text on demand, or automatically to replies, the prompt or the display), with a preview screen that keeps its sample
  text per rule set. "'find-and-replace and its presets' are NOT how users think of this shit". Before any design:
  "someone needs to figure out/understand how users think of it. when would they need find and replace? what kind of
  edits would they want to do to a chat message; what kind of bad card formats might they encounter and want to patch;
  regex for display (e.g. 'statblock' -> rich html display, although ideally we could do statblocks *better* through
  scripting)" (owner).
- LLM rewrite actions (tense, proofreading, person) with an inline diff.

## Worldbuilding and lore

- Worldbuilding's preview screen (`docs/design/worldbuilding.md`, Screens): the owner said it should have shipped with
  the page.
- "Lorebook entries used for this reply" is redesigned with worldbuilding; activation records and per-message trigger
  highlighting replace WorldInfoInfo. A mark of a reply other than the latest has no control on the Look screen
  (`docs/design/looks.md`, Open questions).
- A lorebook's name is edited where it's shown: the editor header's name is a field, committing it is the rename (one
  request), and the rename button goes, for every book (owner approved 2026-11-08). Renaming a lorebook re-renders the
  whole world info drawer.
- A card's own book is reached only from its character, never listed among worlds.
- Ordering global lorebooks needs a real order, not a leading-space hack.
- Card `enabled` vs ST `disable` on import; a book saying 19 entries but rendering none.
- Chat ↔ lorebook reverse map. Import lorebooks from a folder like cards.
- Per-branch lorebook entries; conditional entries (if...then); "scan depth cannot exceed 1000"; triggers and scan
  depth hidden on constant entries.
- State beyond layer 1 (time, meters, items, crafting, rollback, per-character histories, a composed turn pipeline,
  consistency agents). State values can be defined by rules over other state values (a schedule: "evenings: in the
  Tankard"); nothing about time or place is built into the state layer, worldbuilding views or activation.
- Per-card scripted tools, sandboxed.
- Guided Generations existing implies missing core functionality. Capability parity with other frontends (Marinara
  Engine's Noodle, Talemate).

## Other

- External media: replace `forbid_external_media` and its per-chat allow. Nothing external is fetched without the
  user's action, not even once on import; shared content (cards, worlds, their looks' fonts and pictures) carries its
  own files by hash; anything else external waits in place and loads by a decision per source, remembered.
- Logging: "[Macro] Warning: Parsing errors detected" logs the whole prompt. Best-in-class logging: short, structured,
  nothing dumped; an ordinary action logs nothing on success ("specifically, single updates shouldn't log", owner,
  2026-10-02).
- The occlusion engine (`packages/occlusion/src/paint.ts`) models CSS painting by intuition. The browser knows the real
  order (`document.elementsFromPoint`); it is asked, not imitated, or the engine goes.
- `LibraryEngine.query` is unreadable.
- Tokenizer leftovers: opt-in hosted count endpoints, request-time alias lookup, unresearched model families.
- Budget tracking, management, enforcement (money).
- Encryption at rest (opt-in). A CLI for the engine and one for the app.
- Auto-install and management of llama.cpp / koboldcpp / ollama and models (optionally TTS and image gen).

## Tests

- The test suite's run time: "ideally it's <1min if not <15s" (owner, 2026-09-25).
- Tests simulating packet loss, slow connections, high latency.
- `typecheck:dangling-refs` is not a clean gate: its legacy-wide configuration emits thousands of diagnostics,
  including unresolved `/ui/entry.js` types and incompatible server/compiler options (2026-11-20). The package-level
  strict checks pass.
- E2E flaky or failing: `SearchIndexUpdated`, `DrawerEditLock`, `ReasoningSurvivesRerender`, `AutoFixMarkdownGone`,
  `GenerationStop`, `TagRestoreKeepsAssignments`; server `chats-import`, `chats-save`, `chats-save-compat`.
- `TagNamesFromServer`'s `/random` used-tag suggestion check fails even alone (2026-11-20): no suggestion menu after
  Ctrl+Space.
- `MacroValuesFromServer` "a character mention's card shows its creator's notes…": the hover card never opens (fails
  8-9 of 10 alone).
- Typing `/` into the chat box's editor shrinks `.cm-scroller` for ~100ms, so the slash command list placed in that
  window overlaps the editor by 3px; `ChatBoxLiveEditor` "the slash command suggestions show above the editor" fails 5
  of 6.
- `RawActionSendRequestLog` UI cases time out on clicks (a URL autocomplete covers the connect button), more with 4+
  workers: the e2e setup leaves state between tests or races the page.
- A browser test reaches aihorde.net.
