# character-browser

The list of characters: search, sort, filters, folders, saved views, and what one does with several at once.
`server.ts` answers it through ports (`src/character-list-ports.js`, over the engine); the page draws what it is sent.

- What a tab's list shows (`ListState`: filters, order, page, place, selection) is the server's, stored in the tab's
  settings as `character_list/…`. The page sends what the user did (`characterList.change`), never the resulting
  state, and applies the same `changed` from `protocol.ts` at once.
- `LIST_VIEW` is one page of rows. A row, its tags and its picture are things of their own with a version, so rows
  that the page has aren't sent again, and a change of one row sends that row. Tags travel once for all rows
  (`ListView.tags`); a row names those it carries.
- A place is a row and how far it is scrolled past the top, not a page number: if rows came or went before it, the page
  that has the row is shown.
- A selection is ranges of positions in a stated query, plus and minus single rows, so "select all" of thousands is
  small. The server resolves it when something is done with it (`characterList.run`, in steps, as a job).
- Long pages are drawn in slices (`page/slices.ts`), 100 rows a frame, except when a scroll position is to be restored.
- What touches the characters themselves (delete, import, duplicate, pictures) is in `@st/characters`; tags are in
  `@st/tags`.
