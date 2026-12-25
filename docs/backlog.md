# Backlog

The goal is to get rid of the old UI, of loading whole things, and of upstream's ideas. Architecture first, quality later.

1. The engine without napi: done.
2. The new data ([data.md](design/data.md)): in progress.
3. Every page rebuilt on it, loading only what it shows, with the old code deleted along with it. What each page needs, and what comes later, is in [pages.md](design/pages.md).

Fixing something on an old page that step 3 replaces is not a task.

## Now: the new data

- Engine: histories and the recycle bin (`feat/engine-histories`), entries in several lorebooks (`feat/engine-lorebooks`). The recycle bin test for chats fails now and then.
- Engine: the order of relations as one ordered list instead of fractional positions. It changes what is stored, so it comes before the conversion.
- Conversion: the report, then the writing half. Only it reads earlier forms; the app's code for them goes (`settings-document.js`, `adoptCardTags`).
- Server on the new data. Along with it: a card's own lorebook can be renamed; identical prompt breakdown settings are stored once; a stricter check of text edits; why a lorebook with 19 entries showed none (perhaps card entries without `enabled`).
- The new chat page.
- `prompt-model.md`, `worldbuilding.md` and the tests in line with `data.md`.
- **Open:** when damage can't be repaired, does the whole app stop, or only what uses the damaged part?

## Any time

- `engine/examples/measure.rs` no longer compiles; fix it once the engine branches are merged.
- Six `instruct/*` sequences had Alpaca-style values with a Gemma model on December 21: find out what set them, if the user did not.
- Tokenizers: tests for finding one by alias or by a maker's name; tokenizer-model-map.test.js and tokenizer-resolve.test.js still expect some older results.
- Server logging: short and structured, nothing logged on success.
- Leftovers to delete, each after asking: the moving UI codes, one-off scripts, uncalled routes and unused exports, bundled presets never edited, finished worktrees, old backups.
