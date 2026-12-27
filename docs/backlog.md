# Backlog

The goal is to get rid of the old UI, of loading whole things, and of upstream's ideas. Architecture first, quality later.

1. The engine without napi: done.
2. The new data ([data.md](design/data.md)): converted and switched on December 26. Leftovers below.
3. The importers as modules: one per format, file ↔ stored things, and nothing else knows a foreign format. The first piece of the modules design (`git show 362049b6f:docs/design/modules.md`), which the user called "nicely general but not the everything app i wanted". Its other pieces (backends, conditions, books, text transforms, commands, settings) are each pulled out when their area is reworked, never as a project of their own. Independent of step 4, so they can run in parallel. Entry numbers (`uid`) leave the store with it: only upstream's files need them.
4. Every page rebuilt on the new data, loading only what it shows, with the old code deleted along with it. What each page needs, and what comes later, is in [pages.md](design/pages.md).

Step 4 in order (Claude's choice, "up to u"):

1. Slow page load.
2. The four drawers left in the top bar and the bar: gone (what went with them is under "Lost in the migration"). The old page's start code, jQuery and its dialogs are gone too: the app starts by itself (`packages/ui/src/entry.ts`), and the dialogs are on the kit. The files the server and the packages use are out of `public/`, which holds only what a browser fetches. Left: the world activation settings on the old JSX (`packages/features/settings/world-info`).
3. The kit, which the user calls "poisoned still" (December 26): the `@scope` fences, `data-kit`, the `--SmartTheme*` variables, icons built around old stylesheets. After the old UI, because next to it a cleaned kit would be poisoned again.
4. Loading states (skeletons instead of "Loading…"), starting with the chat page, then the remaining pages.

Fixing something on an old page that step 4 replaces is not a task.

## Now: the new data

- The prompt layout stored once for every connection (`prompt-model.md`), then the conversion updated to it, tried once more on made-up data, and run by the user.
- Only the conversion reads earlier forms; the app's code for them goes (`settings-document.js`, `adoptCardTags`).
- Server on the new data. Along with it: a card's own lorebook can be renamed; identical prompt breakdown settings are stored once; a stricter check of text edits; why a lorebook with 19 entries showed none (perhaps card entries without `enabled`).
- The new chat page.
- `prompt-model.md`, `worldbuilding.md` and the tests in line with `data.md`.
- **Open:** when damage can't be repaired, does the whole app stop, or only what uses the damaged part?

## Lost in the migration

The user, December 26: "we shouldnt lose functionality from a migration but not urgent".

- Chat page: enlarging a character's picture by clicking it; a sound on new messages; continuing by sending an empty message; expanding reasoning by default; token probabilities. Compare the old chat with the new page for more.
- A message being edited: moving it up or down, and adding a reasoning block to one that has none. Both were buttons in upstream's edit mode; each needs an operation on the history. Copy and Delete, the other two, are in the row under the message while it is edited.
- Settings that still apply but have no place: CFG (global and per character). The user uses none of these.
- Gone with the drawers, to come back as pages: the editors for logit bias, sampler order, macro colors and auto-continue; "Sampler Select" and the list of setting statements; the connection status always in sight (the Connection page shows it); prompt cost figures; the version shown in the app.
- Gone with the drawers, values kept in the store but without a control because nothing reads them: message sound, streamed text updates per second, messages to load, send to continue, expanded message actions, auto-save of message edits, reasoning auto-expand and show hidden, alert on world overflow, menu bar position.
- Accounts, which the user does not use and may want later at low priority: the account dialog is gone, with login name, password, account picture, logout, reset of settings or of everything, and the admin panel. Backups and settings snapshots are on the page "Backups".
- Gone with the old page's start code: extensions written for the old page, the loading screen, and the debug menu's switch for tracing events.
- What was a group: its name, picture, tags and favorite are stored at its start (`states.describe`), but no page shows or changes them.
- Character editor: creator's notes shown formatted, expanding a field, help per field, putting a greeting into a chat that goes on.
- Personas locked to a chat before `1bc857405` (December 14) don't apply. The raw `persona` value is still in the store. Open: does the user want the locks back?

## Any time

- Six `instruct/*` sequences had Alpaca-style values with a Gemma model on December 21: find out what set them, if the user did not.
- Server logging: short and structured, nothing logged on success.
- Leftovers to delete, each after asking: the moving UI codes, one-off scripts, uncalled routes and unused exports, bundled presets never edited, finished worktrees, old backups.
- Out-of-the-box support for llama.cpp, Ollama and the like. The user, December 26: "we should probably have ootb support for llama.cpp, ollama etc eventually". How far it goes, the same day: "zero setup no matter their existing setup". And: "keep in mind users might not want the vram and/or disk usage". On what Claude proposed for it: "zero. control. its so fuckign garbage". None of the proposals was right; nothing beyond these words is settled.
  What was wrong with the proposals, in the user's words: "why the hell do we not manage ollama. why hide the mechanisms and have them play roulette on whether ollama or llama.cpp or vllm etc is running it".
- Marking the words in a message that brought up a lorebook entry: the old chat did it, the new one only lists the entries.
- Renaming a view in a world of 3,000 entries takes over 5 seconds (`WorldbuildingLongWorlds`, "fills the pane…").
- Variables for cards (`{{getvar}}`, `{{setvar}}`): removed December 1. The user on November 30: ideally "state on the 'virtual' root node that all the first messages attach to"; global ones "probably don't support for now pending design". Needs cards to read and set what a state holds, as trackers do.
- `/api/tab/used` is posted on input, every 3 seconds at most, only so that a new browser tab starts with the settings of the last used one. The server can tell from the socket.
- New-tab page: recent history first, one character search, no list of pages or shortcuts (Claude's proposal, not answered). The settings pages for Characters, Personas and Backgrounds move onto the real pages.
- One-off cleanup of the store: raw values of old chats that nothing reads (`variables`, `persona` after the locks are settled) and blank notes.
