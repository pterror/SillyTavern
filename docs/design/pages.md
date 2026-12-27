# What each page needs

Step 3 of the [backlog](../backlog.md): the part for a page is read when that page is rebuilt. **Decide** marks a question for the user, asked then. What comes after all pages is at the end.

## For all pages

- No page or operation loads a whole thing (character, card, settings); a read names the fields it wants.
- What pages and the server exchange (`client-server.md`): keep what a device got across reloads and resume from there; send dependent questions in one trip; show changes at once, also offline; send stored bytes as they are.
- Each action saves once, so none is left half done when the server stops (the actions listed in `saves` in the features' `server.ts`).
- Request timing built into the architecture, with no code per endpoint: time per step and size of the answer's large parts, always measured, sent only when asked for.
- Code both sides use moves out of `public/scripts/` into a shared package (77 files in `src/` import from there).
- Everything on interact and one design system: fewer settings, settings next to what they affect, fewer affordances, no needless mouse travel, clicks or steps, no clutter, nothing to memorize, no condescending wording (prior art: `~/git/cyoa`, `~/git/pteraworld/src/games`).
- Rewrite every label, hint and message written under the old "clear to a layperson" rule.
- Heading toward 30k lines (now over 260k; not a hard budget). Direction, not settled: the extension-points design, `docs/design/modules.md` at 362049b6f.
- Missing in interact: shortcut hints in menus, window splitter, menus that open on hover, a failing grid test, the feed workaround in the kit.

## Window, tabs and menus

- The drawers and their bar go away (AI Response, Formatting, User Settings, Character Info, the API button).
- Several chat tabs at once.
- Drag tabs between strips (interact has it; `TabStrip.tsx` only reorders within one).
- Any action can get a control: button, shortcut, gesture, placement.
- The command palette reaches every action and every setting. It is the last resort for finding something, not what
  replaces a button or a menu. Its field is always in sight, at the far end of the tab strip in the window's top right
  corner, and names the key that opens it.
- Context menus: underline each action's access letter; pressing it chooses the action.
- Touch: swipe gestures and swipe menus, a marking menu with left and right as previous and next, no long press.
- Search, in every box: filter pills, keyboard use, `"a b c"` vs. `name:"a b c"`, repeated searches cached.
- Search history, in every box: Up/Down and a dropdown on focus, each entry deletable; saved searches and saved views are one thing, managed on one screen; each message's swipes and each card's greetings have their own. **Decide:** record on Enter or on acting on a result? Repeats move to the top, no limit, kept with the account, can be paused?
- Batch management of most things. Toasts with a details popup, also after copying.
- Startup: drop unneeded steps, stop running steps one after another, a service worker, no reload request beyond the first.
- Check whether tab icons got bigger, as asked.
- **Decide:** what is a tab: settings, the character list, character info, editors, the swipe viewer, dialogs?

## Chat

- Bring characters in and take them out at any point; one page for one character or many.
- Load only what is shown: opening a chat can still send the whole card.
- Lorebook beside the chat with the triggered entries highlighted, also for a selected message. **Decide:** for a range of messages too?
- Redesign "Lorebook entries used for this reply" with it; the Look screen has no control for marks of replies other than the latest.
- Remove branch navigation (`extra.branches`); design better bookmark navigation.
- Tree editing: insert, cut and delete, as a branch or in place, with real deletion.
- Greetings: one equal to a card's greeting links to it, so editing the card's updates the chat and a chat edit can be applied to the card; editing twice with no message between doesn't keep the first edit as a swipe; arrows step through the card's greetings, skipping edits. Optional: when each was edited, maybe its history (needs design).
- Show a swipe or greeting in the chat from places other than the swipe list.
- Example messages: on the server, rendered and edited like messages, one turn at a time, newlines as normal markdown.
- External media, in place of `forbid_external_media`: nothing external is fetched without a user action, not even on import; shared content carries its own files by hash; the rest waits in place and loads by a remembered decision per source.
- Tags on bookmarks, messages and greetings. Export from any message.
- Remove the quiet prompt.
- **Decide:** greeting taglines: where are they stored?

## Characters

- The character list, tags, and a list and search of chats across characters, by latest message.
  A character's name should also find the chats they are in. The engine knows who is in a chat without reading it (`WHO_IN`, `chats.of`), but the search ranks a document only by its own text and tags (`engine/src/search/query.rs`), so it needs the names of who is there as another source, the way tags are one.
- Tag clicks and other writes without loading or resending whole things.
- Fold in the SillyTavern-CharacterLibrary extension without its custom protocol: first list everything it does, from its code, then build it from its libraries.
- Favorite tags instead of a yes/no favorite (prior art: e-hentai). Bans of tags, authors etc. per user.
- An engine index for what closed folders hide (scanned now). Make `LibraryEngine.query` readable.
- Renaming a character as one action.
- **Decide:** does "Advanced Character Search" stay? It was questioned.

## Personas

- Clicking a persona opens it (it also uses it now).
- The description's live macro preview and expand button are back.

## Worldbuilding

- Preview screen: type text or pick messages and see which entries come up, what brought each up and what the budget cut, drawn in their looks, with sample text kept per world (mockup linked from `worldbuilding.md`).
- Chats that use a lorebook, shown at the lorebook. Import lorebooks from a folder, like cards.
- A real order for global lorebooks instead of the leading-space hack.
- Conditional entries (if … then). No scan depth offered on constant entries.
- Job steps reach tabs through a store watch, not the `worldbuildingJobStep` event; then the overview updates that slow down with scrolling.
- Check whether renaming a world still switches to the chat tab.

## Settings, connection and theme

- Redesign the settings; the ad-hoc user settings are questioned as a whole.
- The connection doesn't ask for chat or text completion (`connection/mode`).
- Connection, from upstream `09715ac74`: endpoint, key and model change together, credentials belong to their endpoint, echoed credentials are redacted.
- Context size is read for the connected model, not written into the preset by "derive context size".
- The theme is CSS, not a fixed list of settings, with an inspect mode.
- Styling per thing in messages, cascading through the settings and look levels, instead of dialogue colorizing.
- Backgrounds are part of the theme; rename `__transparent`, `_black`, `_white`; fix `__transparent`'s odd size.

## Editor

- One editor for every feature and every prompt text field (`editor.md`); three exist now.
- **Decide:** unsaved edits: what should happen? (needs design)

## Limits and counting

- **Decide:** should there be opt-in token counting by hosted services?
- **Decide:** "scan depth cannot exceed 1000": a higher limit, or none?

## Later

- The commit checks go back in after all of this; Git points at a hook that checks nothing now. The old code has 1,666 type errors.
- Tests run in under a minute, ideally under 15 s (`tests/` alone takes about 108 s).
- Browser tests reported failing: `SolidGroupLists`, sometimes `CharacterEditorPage`; one server test about cutting a path fails now and then.
- Engine corruption errors name keys by their constant, not in prose; two comments reported wrong (`createNewGroupChat`, SiliconFlow).
- Text rules (regex): **the user decides the design.** First learn how users think of them: when they need find and replace, what edits they make, which bad cards they patch, regex for display. A prompt-only rule keeps the original text on Continue (`e2bd69112`). Imported regex presets state `regex/*` settings nothing reads.
- **Decide** for each feature `3c14df094` removed: quick replies, Data Bank, expressions, TTS, image generation, vectors, translate, memory. Keep upstream's fixes: `34c64d4ec`, `7f5b14760`, `a3dbc3858`, `d4c16a106`, `44de27b9d`, `94b97b7c9`.
- Rewriting by the LLM (tense, proofreading, person) with an inline diff.
- A `{{char}}` mention can bring in that character's definitions.
- Mad libs and multiple-choice greetings, generalized.
- Multiplayer chats (a mutex is an acceptable compromise).
- Facts whose value is a rule over other facts (a schedule: "evenings: in the Tankard"), a composed turn pipeline, consistency agents.
- Sandboxed scripted tools per card.
- What Guided Generations, Marinara Engine's Noodle and Talemate can do that the app can't.
- Store: backups, restore, and files stored by content hash with pins and charges per account; then cleaning up unused images and attachments.
- Accounts redesign. Opt-in encryption at rest. A CLI for the engine and one for the app.
- Install and update with nothing to install first, build or run by hand; the app keeps itself current, with a way back (`install-and-update.md`).
- Card formats: AVIF and GIF cards, CharX export.
- Links to SillyTavern's docs become internal docs. High-quality passes over the docs, the UX and the in-app help.
- Rename the app to Icarus. Tentative icon: `~/icarust.svg` (not final, looks slightly off).
- Native apps. Cloud sync.
- Budget tracking, management and enforcement (money).
- Install and manage llama.cpp, koboldcpp, ollama and models; optionally TTS and image generation.
