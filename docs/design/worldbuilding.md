# Worldbuilding

The tool for building, reading and using worlds. The screens are on the canvas:
https://claude.ai/artifact/SWFyMbRtYtRZv8yPQxCwST (boards named below in **bold**). The store and server side is
`worldbuilding-store.md`; how names are drawn is `name-styles.md`.

## The model

A world knows nothing about prompts, chats, cards or lorebooks; those are how the app reads and shares worlds
(`prompt-model.md`, Reading worlds). A lorebook is a world's format for import and export, not its storage. "World" is
the word the UI uses.

- **One source of truth.** The world's changes are the only source; the current state, the index (names to entries,
  mentions, what refers to an entry) and every view are derived and never written by hand. Derived data may be stored
  as an index, never as a second source of truth. Collaboration is "architecturally supported, not necessarily
  everything all at once" (owner).
- **Entries.** Everything in a world is an entry: a place, a person, an event, a rule, a group, the world itself. An
  entry's id is stable across renames and moves. Fields are open; a kind is a set of fields used together, never a
  type an entry must have. A new entry exists at once, blank.
- **Names.** A name is how an entry is referred to: an occurrence of it in text is a reference to the entry, so a name
  is drawn in the entry's look, linked, found by search, and its occurrences are the entry's mentions. Links are names
  found in the text, not markup written into it, so the text is exactly what was written. A name shared by several
  entries refers to each; the reader shows the choice rather than picking one.
- **Relations** are optional: a world with none is a set of entries. No relation kind is built in; each world's author
  names its kinds. Mentions are derived, never core. Values are inherited along relations only where a world's
  settings say so (`settings.md`, Relations).
- **Predicates** select entries: a field compared with a value, words in a text, related (by a given kind to an entry
  in a set, one step or any number), combined with all / any / not.
- **Sharing** is choosing entries; everything they're in or refer to comes with them. A format that can't say
  something lists it as lost, never drops it silently.

## Entries

An entry has:

- **text**: what it is, read by people and sent to the model.
- **keys**: everything that brings it up. Each key is a **name** of the entry or a **trigger**; names are always a
  subset of the keys. Both are matched the same way; only names link.
- **title**: upstream's `comment`. Never sent to the model and never matched; shown as a name only when it equals one
  of the entry's names. An entry with no name is shown by its title; with neither, by the opening of its text.
- **picture** and **small picture** (optional): the small picture defaults to the picture, or a crop of it, or another
  image. Images are stored by content hash.
- **relations**, **placement** (where and when it goes into the prompt) and **look** (how its names are drawn).

Names are linked and drawn in the entry's look wherever they are written: chat messages, other entries' text, lists
and cards. The words that brought an entry into a reply are marked in the chat (the trigger mark, `name-styles.md`).

An imported book keeps its titles and keys. Upstream has no names, so nothing in it links; the world's page offers,
once and undoably, to mark as names the keys equal to their entry's title, and says how many. Imported entries keep
the order upstream's editor showed (`displayIndex`).

## Relations

A relation has a **kind** and goes from one entry (its source) to another. A world keeps a list of its kinds, each
named by the author; a relation names its kind by id, so renaming a kind renames it everywhere. Any shape is allowed:
several targets of one kind, and loops. The relations of a kind targeting an entry are an ordered list
(`ordered-lists.md`).

- A **weak** relation draws the entry in the target's region but doesn't keep it off the top level. It is how a loop
  is drawn: when a change leaves an entry held only by a loop, the answer says so and the page offers making a
  relation weak.
- Deleting an entry removes every relation that targets it, in chunks; until a relation is removed it still shows in
  the deleted entry's place, so nothing disappears. Restoring undoes all of it. Merging one kind into another works
  the same way, and meanwhile the first can't be picked.
- Kind names are the author's words, so the app never builds sentences from them: "in: The Lantern House", "owes →
  Ilse Varro", "works at · The Pale Choir → The Lantern House".
- On an entry's page its relations are its first line; clicking one changes or removes it. **+ relation** picks the
  kind (search ignores case), then the target; a new kind is made only by an explicit **New kind…** step.

## Views

A world is seen through **views**, shown as tabs. A view is a **filter**, zero, one or two **axes**, a **grouping
relation** inside each cell, an **order**, and cards or rows.

- **Filter**: the search box, the app's one search with the same syntax everywhere. A region's search button adds it
  to the filter as a chip. A relation filter is **directly** or **at any depth**, chosen per filter.
- **Axes**: chosen filters (each, or each combination, is a column or row), or an ordered value the world defines (a
  timeline is one axis; a map is two over the author's image). None is built in. No axes is the **overview**, one a
  **board**, two a **grid**; as rows, a **table** whose columns are fields the reader picks.
- **Grouping inside a cell**: an entry's card shows its name in its look, small picture, text (cut at the last whole
  line with an ellipsis, never a fade) and relations line. An entry that relations of the grouping kind target is a
  **region**, headed by its own card and holding its sources' cards, filling whole rows then a **"+N more"** tile. An
  entry with several targets appears in each region. Drawing stops where it would repeat. The top of a cell is its
  entries with no strong relation of the grouping kind. The card doesn't follow the character card's layout ("there
  is zero fucking reason for lorebook ui to mirror character card ui", owner, 2026-11-03).
- **Moving**: a card's menu has **Move to…**, **Also put in…** and **Take out of [group]**. Dragging a card changes the
  relations that define where it is, with a label showing the change and "Alt: keep both"; dropping between cards
  sets its place. Alt+arrows move a card within its group.
- **Selecting**: a selection is a filter plus exceptions, never a list of entries, so a bulk action (Set, Move to, Also
  put in, Delete) is one action at any size; the bulk bar says what is selected ("All 14 matching, except 1"). Cards
  follow the established conventions for cards and photos: a checkbox on hover, Shift-click for a range, Ctrl/Cmd-click
  to add, select all, a select mode on touch. Rows: dragging down the checkbox column selects a range. Rows reorder
  only from a grip, shown only when the view's order is the author's own.
- **Saved views**: the author's views are stored on the world. A reader's change shows a dot and **Save** /
  **Discard**; saving layers it over the author's view for that reader; **Reset to the world's** drops the layer. A
  reader can add views of their own.

## Working at any size

Everything works at 10 billion entries with no cost per entry, and the page holds only what it shows. Regions, "+N
more" counts and the top of a cell come from indexes and counts kept on write; cells of a board or grid are
intersections of filters, read a page at a time, with counts read up to a cap ("1,000+"). Filters run on the server
against the indexes and show results as the reader scrolls, without totals. Repeats are caught along the drawing path,
never by walking the graph. Mentions come from the book's search index, checked with the activation matcher, so a
mention is there exactly when recursion would see it.

## Placement

Where an entry goes in the prompt belongs to the entry. A button in the entry's header, beside the Look button, opens
**In the prompt** as a popover, with a dot when anything differs from the defaults. It shows the entry's size in tokens
and a sentence whose parts are edited by clicking them: **Comes in** when it's brought up / always / never; how often;
**Goes** (before or after the description or examples, top or bottom of the note, or N messages up, with a role);
**Order among entries in the same place**; **+ More** adds the rest of upstream's fields as sentences when set.

Every setting of an entry is editable on the overview: "editable. on the overview. doesn't mean visible for all
entries everywhere" (owner). Its full settings open in place; cards stay minimal.

## Screens

- **In the chat** (`Main`, `PhoneChat`): names drawn in their looks and linked; trigger words marked; pointing shows the
  entry's card with what brought it up for that reply; clicking opens the entry; on a phone a tap shows the card from
  the bottom with Open.
- **The world's page** (`Front`, `World`, `Huge`, `PhoneWorld`): the world's picture, name and description, the view
  tabs and view bar, then the view.
- **Board, grid and rows** (`Board`, `Grid`, `Table`); **Moving between groups** (`Arrange`, `Drag`); **Imported book**
  (`Imported`); **Look** (`Style`, `LookChar`, `name-styles.md`).
- **An entry** (`World`, `PhoneEntry`, `Write`): relations line; picture and title; **Brought up by** (names in the
  look, triggers plain; clicking a key switches or removes it; **+ name**, **+ trigger**); the text, edited in place with
  names linked as typed; selecting words offers a new entry with that name or adding the words to an entry as a key;
  what points at it, one section per kind, then mentions; **+ New entry** with the relation it will get. The header
  holds Look, In the prompt and ⋯ (Move to another world, Delete).
- **Preview**: a place to try text against the worlds: type text or pick messages and see which entries come up, what
  brought each up and what the budget cut, drawn in their looks. Its sample text is kept per world. "ideally available
  in parallel (= when editing) but shouldnt take up space when the user doesnt need it" (owner).
- **Two tabs editing one entry**: "conflict dialog, bonus points for diffs" (owner).

## Compatibility

Entries are stored per book in the engine, keyed by upstream `uid`, ordered by `displayIndex`. This tool's data on an
entry (names, relations, look, small picture) lives in the entry's `extensions`, so it round-trips through card books.
A world's own data (views, grouping default, shared looks, fonts) is stored on the book. Each reply stores its
activation record in the same write as the reply: each entry that came up and why, the spans each key matched, its
placement, and what was cut and why. The trigger mark and the card's "brought up by" read it.

## Architecture

Looks, views, selections, relations and search are general mechanisms of the app, built once for every kind of thing
(entries, characters, personas, bookmarks, chats); worldbuilding is their composition plus keys, activation and
placement. The page is built on interact's modules (`~/git/interact/packages/list`) and keybinds and holds only what
is on screen; a gap in interact is fixed there, never as a worldbuilding feature. When this lands, the old World Info
drawer (`public/scripts/world-info.js`) and everything only it uses are removed in the same change.

## Open questions

- Whether the "+N more" tile is a stop in reading order (it is now).
- What a filtered region shows when entries in it match but its own entry doesn't (the owner's). Until decided, the
  results are plain cards in the search's order.
