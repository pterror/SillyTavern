# Worldbuilding: store and server

What the engine keeps for worldbuilding (`worldbuilding.md`), what each write touches, what each read costs, and the
operations the page uses. `b` is a book, `e` an entry's entity id, `k` a relation kind's id, `t` a target's entity id.

## Relation kinds

A world's kinds are book fields `\u0001relationKind:<id>` = name, carried in a world file as
`relationKinds: [{ id, name }]`. Relations name a kind by id, so a rename is one write. Names need not be unique. A
kind can be deleted only when no relation uses it and it isn't being merged.

**Merging A into B** marks A (`\u0001relationKindMergingInto:<A>` = B, kept as `KINDS_BEING_MERGED`); from then A can't
be picked, B can't be deleted or merged. A job rewrites each live source's relations of A to B in chunks, found from
A's own indexes, never by scanning the world; every state partway is valid. A deleted entry's relations of A are
rewritten when it is restored; the marker stays as the record "A was merged into B" while any deleted entry holds one.

## Names and the label

An entry's names are `extensions.names`, a list kept to strings that are keys of the entry, in the keys' order, by one
function every write passes (`withNamesOfItsKeys`). The engine reads names as the keys the field marks, so a name is
always a key.

An entry's **label** (`entry_label::label`, `{ thing, text, labelKind }`): its title when it has one, shown as a name when
one of its names has the title's words; else its first name; else the opening of its text (to the end of the line, at
most 120 characters).

**Keys shared between entries**: `KEY_ITEMS_BY_TEXT (b, text)` counts the live entries' key items with that text and
`KEY_ENTRIES_BY_TEXT (b, text, e)` lists them, kept by every key write, so an entry's page says per key how many others
have it, and a key's popover lists a bounded page of them.

**The imported-book offer**: each entry's state (named; offered: it has a title, and a key with the title's words that
isn't a name) is kept by its own writes, with counts per book. The book field `\u0001nameSuggestion` is absent (offered),
`marking`, `done`, `declined` or `undoing`. Marking and undoing are jobs in chunks; each marked entry gets a mark record
of the names it added, which a later names write by anyone else drops, so Undo leaves the author's own choices alone.

## The stored relation

One extension field of the source entry, `extensions.relations`:

```json
[{ "kind": 1, "targetEntry": "4711" }, { "kind": 2, "targetEntry": "4790", "weak": true }]
```

- The target is named by **entity id**, which the store never gives to another entity. A second `(kind, target)` is
  ignored. A value of another shape is kept as written and holds no relations.
- The relations of kind `k` targeting `t` in book `b` are one ordered list, `(b, k, t)` (`ordered-lists.md`, World
  relations). Placing a relation names the source it goes after.
- **World files carry keys**: a file's relation names its target by key (`"target": 12`); reads translate entity ids
  to keys and writes translate back, leaving out anything that names no live entry of the world. No file carries an
  entity id.
- **Kept relations**: every write that replaces an entry's relations list carries over, unchanged, the stored relations
  whose target isn't live. A kept relation changes only by its own action (`removeRelation`), its source's deletion or
  restore, or its target's restore or erasure.
- This field is the only source of truth; everything below is derived from it by the entry's own writes, through one
  hook (`book_stats::owned_value_changed`).
- The store refuses a commit that ends with a relation naming something that isn't an entry of its world (live, or
  deleted and restorable) or a kind the world has. It is checked once at the end of the commit, so a world can be
  imported in any order and with loops. Moving an entry to another world drops its relations.

## Deleting and restoring an entry

Deleting D is one change. D is gone at once and every relation targeting it stops counting; the relations stay written
in their sources, **kept**: the store rewrites nothing a user wrote. While relations in use still target D, D's place
stays in the world's order, shown under each such kind, so nothing disappears. Up to `RELATION_CHANGES_PER_STEP`
(1,000) relations are made kept in the delete's own commit; the rest by job steps (`DELETION_IN_PROGRESS`), each a short
derived-only commit, redone after a crash.

Restoring D stops a running deletion, brings D's own relations back from its field (rewriting kinds merged since), and
puts the relations kept while D was deleted back in use, by steps (`RESTORE_IN_PROGRESS`). A kept relation lives until
its target is restored or erased, or it is removed by its own action.

## Jobs

| Job | Found by | One step | Ends when |
|---|---|---|---|
| a deletion | `DELETION_IN_PROGRESS` | up to 1,000 relations targeting the entry made kept | none in use targets it |
| a restore | `RESTORE_IN_PROGRESS` | up to 1,000 kept relations put back in use | none kept targets it |
| a kind's merge | `KINDS_BEING_MERGED` | up to 1,000 sources rewritten from A to B | no live source has A |
| a merge record's end | `KIND_MERGE_RECORDS_DUE` | the record deleted | at once |
| marking title keys / undoing | `NAME_SUGGESTION_RUNNING` | up to 1,000 entries' names written | none is offered / no mark is left |
| a bulk action | `BULK_JOBS` | up to 1,000 selected entries acted on, with the cursor | its walk ends |

A failed step stops its job until the store next opens; a restarted server finds running jobs by their markers and
carries on. After every step the loop check runs on what it changed, and the world's open tabs are pushed the result.

## Indexes

Per relation in use: `RELATIONS_OF_ENTRY (e, k, t)` (its state: in use, or kept while its target or source is deleted;
its strength), `RELATIONS_BY_TARGET`, and its place in the ordered list `(b, k, t)`. Kept relations are indexed by
target and by kind for restores and merges.

**The world's order** is one counted radix tree per book (`world_order_tree.rs`) over every entry by `displayIndex`
(else its numeric key). Its nodes count, per slot, the entries held by each kind (having a strong relation of it) and
the places of deleted entries. **The top of a cell** for kind `k` is every entry minus those held by `k`, minus deleted
entries, plus deleted entries' places that `k` still targets: a complement kept on the same tree, which costs nothing
until an entry gains the kind. Changing the grouping kind reads another slot, never a scan. Weak relations aren't
counted, which is all that makes them weak.

No write touches anything per other entry; per-relation work for a deletion, restore, merge or bulk action is spread
over steps of at most 1,000.

## Loops

An entry held only by entries in a loop that nothing at the top level holds appears nowhere. The store keeps no
reachability state. Instead, after a commit that writes an entry's relations, the server walks up from each such entry
through its strong relations of each kind, sharing one visited set and one limit of visits per write; a walk that runs
out without reaching the top names the loop (`unreachableLoops`), so the page can offer making a relation weak. Past the
limit the check says nothing more, and an unreached entry stays findable through search.

## One request's budget

An action has 200 ms; at an assumed 8 µs per key read (not measured: it should be measured on the slowest storage the
app runs on) that is about 24,000 reads (`READS_PER_REQUEST`). An answer is a stream of parts: the first part carries
what the action changed on screen (the views its result names its own) and has to fit the budget; each later part,
one view each, fits it again. The user's other tabs are pushed after the acting tab's answer.

The bounds derived from it are in `packages/areas/worldbuilding/protocol.ts`: an action's own work (loop check and
walks) gets 4,000 reads, the rest goes to one view's bounded reads. A card costs about 12 reads drawn with its looks,
so one read draws at most 1,571 cards; a text is looked through for names up to about 6,200 characters; "what mentions
it" looks through at most 1,047 entries per read and then offers **Look further**; a selection holds at most 1,571
picked entries. Each bound is passed to its read. Not bounded: each chip's walk up from a search hit
(`CHIP_WALK_VISITS`), the search's own work, and a job step's work besides its walk and loop check.

The page says how regions are drawn: the request carries, per nesting level, the columns and rows a region shows and
how many characters of text a card carries. A region shows all its sources when they fit, else all but one cell and a
"+N more" tile.

## Operations

Navigation, viewport updates and stored edits are separate operations; a new UI operation uses navigation for a
change of destination, the viewport for read geometry and range, and an edit for stored data, never navigation merely
to reload data. Every request is validated by the schemas in `packages/areas/worldbuilding/protocol.ts`.

- **Navigate** has one shape: `{ to, overview: { layout, ahead }, backlinks: { layout, endRank } }`. `to` is a world
  (by id, or the last opened when null, with its grouping and optionally an occurrence to open around), an entry by
  id, a character's own book, an entry of the current world, or back. Opening a world opens its overview, kinds and
  last change in the same request. The world last opened is a choice of the user, so it follows a rename.
- **Viewport** takes only `{ layout, ahead }`: it changes the current overview's layout or extends its range, keeping
  what was read, and can't change the destination, entry, filter, selection or saved view.
- **Edits**: relation kinds (create, rename, delete, merge); relations (add, move, remove, set weak), each naming its
  book and placing by the source it goes after; entry text, title, keys and placement, each a write of the entry as
  stored at that moment; create, delete, restore and move entries; worlds (create, duplicate, import, rename, delete,
  export, used in every chat); the filter (`setFilter`, `showResults`), the selection (`select`, `selectAllMatching`,
  `selectNone`) and `bulk`; the names offer's actions.
- **Views**: the overview, relation kinds, last change, the open entry, what points at it, the worlds list, the world
  header, results, selection, running bulk jobs, and target search (`found`). A view a write changes is answered or
  pushed to every tab showing it.

An occurrence's key is the path of entity ids from its top-level entry (`12/45/78`; a "+N more" tile is `12/45/+`); in
what points at an entry it starts with `<kind>@<entry>`.

## What mentions an entry

A source mentions an entry when the activation matcher finds one of the entry's names in its text. The book's search
index narrows the candidates when every name holds a word the index can look up; otherwise the read walks the world in
its order. Either way a read looks through a bounded number of entries and says where it stopped.

## The names a text writes

An entry's text links a name of another entry where the activation matcher finds it (overlaps: first, then longest).
`NAMES_BY_FOLD (b, fold, e)` indexes names by a case fold that never loses a name the matcher finds, and names the index
can't look up (macros, regular expressions) are checked one by one. Every candidate is checked by the matcher, so links
are exact. At the bound the read answers what it found with `linksComplete: false`, and the page says not every name
was looked for, so an unlinked word is never claimed to be no name.

## The filter

Its words are the app's one search (`src/search-clauses.js`) over the world's search index, with a world's fields as
labels (`key`, `title`, `text`, `group`, `secondary`). A chip is a relation filter: kind, target, directly or at any
depth. With words, results are the search's hits in relevance order and a chip checks each hit by walking **up**; with
no words, the leading chip's region is read in its drawing order. Results have no ranks or totals: they are read by
cursor as the reader scrolls, and a cursor is tagged with the filter it was made under.

## Selections and bulk actions

A selection is tab state: `{ book, base, filter, except }`, base `none` (the exceptions are selected) or `matching`
(what the filter matches, but the exceptions). Its count is exact for the whole world and counted up to a cap for a
filter. `bulk` freezes the selection into a job (book fields `\u0001bulkJob:<n>` and its cursor) and runs the first
chunk in its own request, so up to 1,000 entries is one commit. Walks go by entity id or key, which never change, so
each entry is met once.

## Existing stores

The server refuses a store until it has run the one-time conversions (`CONVERSIONS` in `src/user-stores.js`), each
run with the server stopped:

- `scripts/convert-lorebooks-to-worldbuilding.mjs`: rewrites relations to name targets by entity id, puts every entry
  in its world's order, indexes relations, keys and names, and sets each entry's names offer state.
- `scripts/convert-card-lorebook-copies.mjs`: deletes every world made from a character's own lorebook by upstream's
  "Import Card Lore", whatever edits it has had since ("EVERY lorebook that was converted from an embedded one MUST go
  IRREGARDLESS of edits", owner, 2026-11-10). Such a world is told by the `originalData` upstream wrote into it, so a
  world upstream duplicated or re-imported from one goes too. No write takes such a world again.
