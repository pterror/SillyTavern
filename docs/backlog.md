# Backlog

The goal is to get rid of the old UI, of loading whole things, and of upstream's ideas. Architecture first, quality later.

1. The engine without napi: done.
2. The new data ([data.md](design/data.md)): in progress.
3. Every page rebuilt on it, loading only what it shows, with the old code deleted along with it. What each page needs, and what comes later, is in [pages.md](design/pages.md).

Fixing something on an old page that step 3 replaces is not a task.

## Now: the new data

- Who is present, who speaks next and rounds of replies, on the server: finished on `feat/server-turns`, to be merged at the next restart.
- Engine: histories and the recycle bin (`feat/engine-histories`), entries in several lorebooks (`feat/engine-lorebooks`). The recycle bin test for chats fails now and then.
- Engine: the order of relations as one ordered list instead of fractional positions. It changes what is stored, so it comes before the conversion.
- Conversion: the report, then the writing half. Only it reads earlier forms; the app's code for them goes (`settings-document.js`, `adoptCardTags`).
- Server on the new data. Along with it: a card's own lorebook can be renamed; identical prompt breakdown settings are stored once; a stricter check of text edits; why a lorebook with 19 entries showed none (perhaps card entries without `enabled`).
- The new chat page.
- `prompt-model.md`, `worldbuilding.md` and the tests in line with `data.md`.
- **Open:** when damage can't be repaired, does the whole app stop, or only what uses the damaged part?

## Any time

- Card export: the right extension and type for a WebP or JPEG card exported as PNG; export as WebP and JPEG.
- Themes using `lab()` or `color()` count as dark.
- Three failing tests: `displayed-thumbnail`, `settings-save-partial`, `thumbnails`.
- Benchmarks that no longer run: `scripts/bench-search-synth.mjs`, and `engine/examples/measure.rs` once the engine branches are merged.
- The 13 settings that differ from before the conversion, and the missing `include_body`.
- Tokenizers: find names by alias at request time; cover the missing model families.
- Server logging: short and structured, nothing logged on success. After `feat/server-turns`.
- Leftovers to delete, each after asking: the moving UI codes, one-off scripts, uncalled routes and unused exports, bundled presets never edited, finished worktrees, old backups.
