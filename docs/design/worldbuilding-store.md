# Worldbuilding: store and server

Engine data for worldbuilding (`worldbuilding.md`): what each write touches, what each read costs, the operations the
page uses. `b` is a book, `e` an entry's entity id, `k` a relation kind's id, `t` a target's entity id.

## Relation kinds

Kinds are book fields `\u0001relationKind:<id>` = name, carried in a world file as `relationKinds: [{ id, name }]`.
Relations name a kind by id, so a rename is one write. Names need not be unique. A kind can be deleted only when no
relation uses it and no merge involves it.

**Merging A into B** marks A (`\u0001relationKindMergingInto:<A>` = B, indexed as `KINDS_BEING_MERGED`); after that A
can't be picked, and B can't be deleted or merged. A job rewrites each live source's relations of A to B in chunks,
found from A's own indexes, never by scanning the world; every intermediate state is valid. A deleted entry's relations
of A are rewritten when it is restored; the marker stays as the record "A was merged into B" while any deleted entry
holds one.

## Names and labels

An entry's names are `extensions.names`: strings that are keys of the entry, in key order, enforced by
`withNamesOfItsKeys` on every write. The engine reads names as the keys the field marks, so a name is always a key.

An entry's **label** (`entry_label::label`, `{ thing, text, labelKind }`): the title if any, shown as a name when one of
its names has the title's words; else the first name; else the opening of its text (to the end of the line, at most
120 characters).

**Keys shared between entries**: `KEY_ITEMS_BY_TEXT (b, text)` counts the live entries' key items with that text and
`KEY_ENTRIES_BY_TEXT (b, text, e)` lists them; every key write keeps both. An entry's page shows per key how many
others have it; a key's popover lists a bounded page of them.

**Imported-book name offer**: each entry's state (named; or offered: it has a title and a non-name key with the title's
words) is kept by its own writes, with counts per book. The book field `\u0001nameSuggestion` is absent (offered),
`marking`, `done`, `declined` or `undoing`. Marking and undoing are jobs in chunks; each marked entry gets a mark record
of the names it added; any later names write drops the record, so Undo leaves the author's own choices alone.

## Stored relations

One extension field on the source entry, `extensions.relations`:

```json
[{ "kind": 1, "targetEntry": "4711" }, { "kind": 2, "targetEntry": "4790", "weak": true }]
```

- The target is named by **entity id**, never reused by the store. A duplicate `(kind, target)` is ignored. A value of
  another shape is kept as written and holds no relations.
- The relations of kind `k` targeting `t` in book `b` are one ordered list, `(b, k, t)` (`ordered-lists.md`, World
  relations). Placing a relation names the source it goes after.
- **World files carry keys**: a file's relation names its target by key (`"target": 12`); reads translate entity ids to
  keys and writes translate back, omitting anything that names no live entry of the world. No file carries an entity
  id.
- **Kept relations**: a write replacing an entry's relations list carries over, unchanged, the stored relations whose
  target isn't live. A kept relation changes only through `removeRelation`, its source's deletion or restore, or its
  target's restore or erasure.
- This field is the only source of truth; everything below is derived from it by the entry's own writes, through
  `book_stats::owned_value_changed`.
- The store refuses a commit that ends with a relation naming a non-entry of its world (entries count when live, or
  deleted and restorable) or a kind the world lacks. Checked once at the end of the commit, so a world can be imported
  in any order and with loops. Moving an entry to another world drops its relations.

## Deleting and restoring entries

Deleting D is one change. D is gone at once and every relation targeting it stops counting; the relations stay written
in their sources as **kept**: the store rewrites nothing a user wrote. While relations in use still target D, D's place
stays in the world's order, shown under each such kind, so nothing disappears. Up to `RELATION_CHANGES_PER_STEP`
(1,000) relations are made kept in the delete's own commit; the rest by job steps (`DELETION_IN_PROGRESS`), each a short
derived-only commit, redone after a crash.

Restoring D stops a running deletion, restores D's own relations from its field (rewriting kinds merged since), and puts
the relations kept while D was deleted back in use, in steps (`RESTORE_IN_PROGRESS`). A kept relation lives until its
target is restored or erased, or `removeRelation` removes it.

## Jobs

| Job | Found by | One step | Ends when |
|---|---|---|---|
| deletion | `DELETION_IN_PROGRESS` | up to 1,000 relations targeting the entry made kept | none in use targets it |
| restore | `RESTORE_IN_PROGRESS` | up to 1,000 kept relations put back in use | none kept targets it |
| kind merge | `KINDS_BEING_MERGED` | up to 1,000 sources rewritten from A to B | no live source has A |
| merge record end | `KIND_MERGE_RECORDS_DUE` | the record deleted | at once |
| marking title keys / undoing | `NAME_SUGGESTION_RUNNING` | up to 1,000 entries' names written | none is offered / no mark is left |
| bulk action | `BULK_JOBS` | up to 1,000 selected entries acted on, with the cursor | its walk ends |

A failed step stops its job until the store next opens; a restarted server finds running jobs by their markers and
resumes them. After every step the loop check runs on what the step changed, and the result is pushed to the world's
open tabs.

## Indexes

Per relation in use: `RELATIONS_OF_ENTRY (e, k, t)` (state: in use, or kept while its target or source is deleted;
strength), `RELATIONS_BY_TARGET`, and its place in the ordered list `(b, k, t)`. Kept relations are indexed by target
and by kind for restores and merges.

**World order**: one counted radix tree per book (`world_order_tree.rs`) over every entry by `displayIndex` (else its
numeric key). Its nodes count, per slot, the entries held by each kind (having a strong relation of it) and the places
of deleted entries. **A cell's top** for kind `k`: every entry minus those held by `k`, minus deleted entries, plus
deleted entries' places that `k` still targets. A complement kept on the same tree, costing nothing until an entry
gains the kind. Changing the grouping kind reads another slot, never a scan. Weak relations aren't counted; that is the
whole difference between weak and strong.

No write does per-entry work for other entries; per-relation work for a deletion, restore, merge or bulk action is
spread over steps of at most 1,000.

## Loops

An entry held only by a loop that nothing at the top level holds appears nowhere. The store keeps no reachability
state. After a commit that writes an entry's relations, the server walks up from each such entry through its strong
relations of each kind, with one visited set and one visit limit per write; a walk that ends without reaching the top
names the loop (`unreachableLoops`), so the page can offer making a relation weak. Past the limit the check reports
nothing more; an unreached entry stays findable through search.

## One request's budget

An action has 200 ms; at an assumed 8 µs per key read (not measured: measure it on the slowest storage the app runs on)
that is about 24,000 reads (`READS_PER_REQUEST`). An answer is a stream of parts: the first carries what the action
changed on screen (the views its result names as its own) and must fit the budget; each later part, one view each, gets
its own budget. The user's other tabs are pushed after the acting tab's answer.

Derived bounds live in `packages/areas/worldbuilding/protocol.ts`: an action's own work (loop check and walks) gets
4,000 reads; the rest goes to one view's bounded reads. A card costs about 12 reads drawn with its looks, so one read
draws at most 1,571 cards; a text is scanned for names up to about 6,200 characters; "what mentions it" scans at most
1,047 entries per read, then offers **Look further**; a selection holds at most 1,571 picked entries. Each bound is
passed to its read. Unbounded: each chip's walk up from a search hit (`CHIP_WALK_VISITS`), the search's own work, and a
job step's work besides its walk and loop check.

The page chooses how regions are drawn: the request carries, per nesting level, the columns and rows a region shows and
how many characters of text a card carries. A region shows all its sources when they fit, else all but one cell and a
"+N more" tile.

## Operations

Navigation, viewport updates and stored edits are separate operations. A new UI operation uses navigation to change
destination, the viewport for read geometry and range, and an edit for stored data; never navigation just to reload
data. Every request is validated by the schemas in `packages/areas/worldbuilding/protocol.ts`.

- **Navigate** has one shape: `{ to, overview: { layout, ahead }, backlinks: { layout, endRank } }`. `to` is a world
  (by id, or the last opened when null, with its grouping and optionally an occurrence to open around), an entry by id,
  a character's own book, an entry of the current world, or back. Opening a world returns its overview, kinds and last
  change in the same request. The last opened world is the user setting `world_info/last_opened` (the world's key); a
  rename here updates it.
- **Viewport** takes only `{ layout, ahead }`: changes the current overview's layout or extends its range, keeping what
  was read; can't change the destination, entry, filter, selection or saved view.
- **Edits**: relation kinds (create, rename, delete, merge); relations (add, move, remove, set weak), each naming its
  book and placing by the source it goes after; entry text, title, keys and placement, each a write of the entry as
  stored at that moment; create, delete, restore and move entries; worlds (create, duplicate, import, rename, delete,
  export, used in every chat); the filter (`setFilter`, `showResults`), the selection (`select`, `selectAllMatching`,
  `selectNone`) and `bulk`; the name offer's actions.
- **Views**: the overview, relation kinds, last change, the open entry, references to it, the worlds list, the world
  header, results, selection, running bulk jobs, and target search (`found`). A view a write changes is answered or
  pushed to every tab showing it.

An occurrence's key is the path of entity ids from its top-level entry (`12/45/78`; a "+N more" tile is `12/45/+`); in
an entry's references view it starts with `<kind>@<entry>`.

## Mentions

A source mentions an entry when the activation matcher finds one of the entry's names in its text. The book's search
index narrows the candidates when every name holds a word the index can look up; otherwise the read walks the world in
order. Either way a read checks a bounded number of entries and reports where it stopped.

## Name links in text

An entry's text links another entry's name where the activation matcher finds it (overlaps: first, then longest).
`NAMES_BY_FOLD (b, fold, e)` indexes names by a case fold that never loses a name the matcher finds; names the index
can't look up (macros, regular expressions) are checked one by one. Every candidate is checked by the matcher, so links
are exact. At the bound the read answers what it found with `linksComplete: false`, and the page says not every name was
checked, so an unlinked word is never claimed not to be a name.

## Filter

Its words go through the app's one search (`src/search-clauses.js`) over the world's search index, with the world's
fields as labels (`key`, `title`, `text`, `group`, `secondary`). A chip is a relation filter: kind, target, directly or
at any depth. With words, results are the search's hits in relevance order and a chip checks each hit by walking
**up**; with no words, the leading chip's region is read in its drawing order. Results have no ranks or totals: they
are read by cursor as the reader scrolls; each cursor is tagged with the filter it was made under.

## Selections and bulk actions

A selection is tab state: `{ book, base, filter, except }`, base `none` (the exceptions are selected) or `matching`
(what the filter matches, minus the exceptions). Its count is exact for the whole world and capped for a filter. `bulk`
freezes the selection into a job (book fields `\u0001bulkJob:<n>` and its cursor) and runs the first chunk in its own
request, so up to 1,000 entries is one commit. Walks go by entity id or key, which never change, so each entry is
visited once.
