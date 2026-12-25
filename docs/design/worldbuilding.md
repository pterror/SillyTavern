# Worldbuilding

The tool for building, reading and using worlds. Screens are on the canvas:
https://claude.ai/artifact/SWFyMbRtYtRZv8yPQxCwST (board names below in **bold**). Name drawing: `name-styles.md`.

## Model

A world knows nothing about prompts, chats, cards or lorebooks; those are how the app reads and shares worlds
(`prompt-model.md`, Reading worlds). A lorebook is a world's import/export format, not its storage. The UI says
"World".

A world is a collection, as a tag or a folder is. Characters and entries can be in several worlds without a copy, and a
character needn't be in any.

- **One source of truth.** The world's changes are the only source. Current state, the index (names to entries,
  mentions, references to an entry) and every view are derived, never written by hand. Derived data may be stored as an
  index, never as a second source of truth. The architecture supports collaboration, not necessarily all of it at once.
- **Entries.** An entry can be about anything: a place, a person, an event, a rule, a group, the world itself. An
  entry's id is stable across renames and moves. Fields are open; a kind is a set of fields used together, never a
  required type. A new entry exists at once, blank.
- **Names.** An occurrence of an entry's name in text is a reference to the entry: it is drawn in the entry's look,
  linked, found by search, and counted as a mention. Links are names found in the text, not markup written into it, so
  the text stays exactly as written. A name shared by several entries refers to each; the reader shows the choice
  instead of picking one.
- **Relations** are optional: a world with none is a set of entries. No relation kind is built in; each world's author
  names its kinds. Mentions are derived, never core. Values are inherited along relations only where the world's
  settings say so.
- **Predicates** select entries: a field compared with a value, words in a text, related (by a given kind to an entry
  in a set, one step or any depth), combined with all / any / not.
- **Sharing** = choosing entries; what is in them comes along, and what they only refer to doesn't. A format that
  can't express something lists it as lost, never drops it silently.

## Entries

An entry has:

- **text**: what it is; read by people and sent to the model.
- **keys**: everything that brings it up. Each key is a **name** or a **trigger**; names are always a subset of the
  keys. Both match the same way; only names link.
- **title**: upstream's `comment`. Never sent to the model, never matched; shown as a name only when it equals one of
  the entry's names. No name: shown by its title; neither: by the opening of its text.
- **picture** and **small picture** (optional): the small picture defaults to the picture; can be a crop of it or
  another image. Images are stored by content hash.
- **relations**, **placement** (where and when it goes into the prompt) and **look** (how its names are drawn).

Names are linked and drawn in the entry's look wherever written: chat messages, other entries' text, lists, cards. The
words that brought an entry into a reply are marked in the chat (the trigger mark, `name-styles.md`).

An imported book keeps its titles and keys. Upstream has no names, so nothing in it links; the world's page offers,
once and undoably, to mark as names the keys equal to their entry's title, with the count. Imported entries keep the
order upstream's editor showed (`displayIndex`).

## Relations

A relation has a **kind** and goes from a source entry to a target entry. A world keeps a list of its kinds, each named
by the author; a relation names its kind by id, so renaming a kind renames it everywhere. Any shape is allowed:
several targets of one kind, loops. The relations of a kind targeting an entry are an ordered list
(`ordered-lists.md`); a relation is placed by naming the one it goes after. A new relation goes last, as do those that
merging kinds brings. In a world file, `relationOrder` has the lists of two relations or more:
`{ kind, target, entries }`, by uid.

- A **weak** relation draws the entry in the target's region but doesn't keep it off the top level. It is how loops
  are drawn: when a change leaves an entry held only by a loop, the answer says so and the page offers making a
  relation weak.
- Deleting an entry removes every relation targeting it, in chunks; until removed, a relation still shows in the
  deleted entry's place, so nothing disappears. Restore undoes all of it. Merging one kind into another works the same
  way; meanwhile the first kind can't be picked.
- Kind names are the author's words, so the app never builds sentences from them: "in: The Lantern House", "owes →
  Ilse Varro", "works at · The Pale Choir → The Lantern House".
- On an entry's page its relations are its first line; clicking one changes or removes it. **+ relation** picks the
  kind (case-insensitive search), then the target; a new kind is made only through an explicit **New kind…** step.

## Views

A world is seen through **views**, shown as tabs. A view = a **filter**, zero to two **axes**, a **grouping relation**
inside each cell, an **order**, and cards or rows.

- **Filter**: the search box, the app's one search with the same syntax everywhere. A region's search button adds it to
  the filter as a chip. Each relation filter is **directly** or **at any depth**.
- **Axes**: chosen filters (each, or each combination, is a column or row), or an ordered value the world defines (a
  timeline is one axis; a map is two over the author's image). None is built in. No axes: **overview**; one: **board**;
  two: **grid**; as rows: a **table** whose columns are fields the reader picks.
- **Grouping inside a cell**: an entry's card shows its name in its look, small picture, text (cut at the last whole
  line with an ellipsis, never a fade) and relations line. An entry targeted by relations of the grouping kind is a
  **region**: headed by its own card, holding its sources' cards, filling whole rows then a **"+N more"** tile. An entry
  with several targets appears in each region. Drawing stops where it would repeat. A cell's top is its entries with no
  strong relation of the grouping kind. The card doesn't follow the character card's layout.
- **Moving**: a card's menu has **Move to…**, **Also put in…** and **Take out of [group]**. Dragging a card changes the
  relations that place it, with a label showing the change and "Alt: keep both"; dropping between cards sets its place.
  Alt+arrows move a card within its group.
- **Selecting**: a selection is a filter plus exceptions, never a list of entries, so a bulk action (Set, Move to, Also
  put in, Delete) is one action at any size; the bulk bar says what is selected ("All 14 matching, except 1"). Cards
  follow the usual card/photo conventions: checkbox on hover, Shift-click for a range, Ctrl/Cmd-click to add, select
  all, a select mode on touch. Rows: dragging down the checkbox column selects a range. Rows reorder only from a grip,
  shown only when the view's order is the author's own.
- **Saved views**: the author's views are stored on the world. A reader's change shows a dot and **Save** /
  **Discard**; Save layers it over the author's view for that reader; **Reset to the world's** drops the layer. A reader
  can add their own views.

## Scale

Everything works at 10 billion entries with no per-entry cost; the page holds only what it shows. Regions, "+N more"
counts and a cell's top come from indexes and counts kept on write. Board and grid cells are intersections of filters,
read a page at a time, with counts capped ("1,000+"). Filters run on the server against the indexes and show results as
the reader scrolls, without totals. Repeats are caught along the drawing path, never by walking the graph. Mentions come
from the book's search index, checked with the activation matcher, so a mention exists exactly when recursion would see
it.

## Placement

Where an entry goes in the prompt belongs to the entry. A button in the entry's header, beside Look, opens **In the
prompt** as a popover, with a dot when anything differs from the defaults. It shows the entry's size in tokens and a
sentence whose parts are edited by clicking: **Comes in** when brought up / always / never; how often; **Goes** (before
or after the description or examples, top or bottom of the note, or N messages up, with a role); **Order among entries
in the same place**; **+ More** adds the rest of upstream's fields as sentences when set.

Every entry setting is editable on the overview; that doesn't mean every setting is visible for every entry everywhere.
Full settings open in place; cards stay minimal.

## Screens

- **In the chat** (`Main`, `PhoneChat`): names drawn in their looks and linked; trigger words marked; hover shows the
  entry's card with what brought it up for that reply; click opens the entry; on a phone a tap shows the card from the
  bottom with Open.
- **World page** (`Front`, `World`, `Huge`, `PhoneWorld`): the world's picture, name and description, the view tabs and
  view bar, then the view.
- **Board, grid and rows** (`Board`, `Grid`, `Table`); **Moving between groups** (`Arrange`, `Drag`); **Imported book**
  (`Imported`); **Look** (`Style`, `LookChar`, `name-styles.md`).
- **Entry** (`World`, `PhoneEntry`, `Write`): relations line; picture and title; **Brought up by** (names in the look,
  triggers plain; clicking a key switches or removes it; **+ name**, **+ trigger**); the text, edited in place with
  names linked as typed; selecting words offers a new entry with that name or adding the words to an entry as a key;
  references to it, one section per kind, then mentions; **+ New entry** with the relation it will get. The header holds
  Look, In the prompt and ⋯ (Move to another world, Delete).
- **Preview**: try text against the worlds: type text or pick messages and see which entries come up, what brought each
  up and what the budget cut, drawn in their looks. Sample text is kept per world. Available alongside editing; takes no
  space when not needed.
- **Two tabs editing one entry**: a conflict dialog, preferably with diffs.

## Compatibility

The engine stores entries per book, keyed by upstream `uid` and ordered by `displayIndex`. For an entry to be in
several worlds it needs an id of its own, with each world holding the id and the order. This tool's entry data
(names, relations, look, small picture) lives in the entry's `extensions`, so it round-trips through card books. A
world's own data (views, grouping default, shared looks, fonts) is stored on the book. Each reply stores its activation
record in the same write as the reply: each entry that came up and why, the spans each key matched, its placement, and
what was cut and why. The trigger mark and the card's "brought up by" read it.

## Architecture

Looks, views, selections, relations and search are general app mechanisms, built once for every kind of thing
(entries, characters, personas, bookmarks, chats); worldbuilding composes them and adds keys, activation and placement.
The page is built on interact's modules (`~/git/interact/packages/list`) and keybinds and holds only what is on screen;
a gap in interact is fixed in interact, never as a worldbuilding feature.

## Open questions

- Whether the "+N more" tile is a stop in reading order (it is now).
- What a filtered region shows when entries in it match but its own entry doesn't. Until decided, results are plain
  cards in the search's order.
