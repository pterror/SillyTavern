# character-browser

Solid UI for the character list and its controls. Data comes from the existing character
repository; its cache, background refreshes, saved-view pins and query protocol are unchanged.

## Character list

- `public/scripts/character-list.js` forwards filter and page requests to the repository, renders its answers, and
  keeps the existing scroll and unread-progress behavior.
- Rows get plain snapshots of tags and group avatars and render their own chips (including expansion). No separate
  row-chip roots or avatar decorators.
- Rows dispatch character, group and folder activation through ports. Group activation takes the full group from the
  current query answer, so rows don't need a resident group cache.
- Bulk selection keeps its query/range representation in the existing selection model; Solid renders the
  checkboxes, count, toolbar and selected rows. Page notifications publish data only: no row listeners, injected
  controls or class painting.
- Bulk commands go through the shared command registry and menu. Touch users get the visible selection and Actions
  controls; there is no long-press handler.

## Search, sort, tag filters, saved views

- `character-list.js`, `tags.js` and `saved-views.js` own query state, persistence and tag management, and publish
  snapshots through each list's controls (`characterLists.mount`). Components get snapshots and injected actions;
  they never fetch or read storage.
- `FolderBreadcrumbs` renders the selected folder filters with shared tag chips and id-based removal. Back
  navigation uses the same ordered folder data, not the DOM. An empty selection removes the breadcrumbs.
- Snapshot updates keep focus on surviving controls.
- Explicit navigation and filter changes flush any pending debounced search edit first, so typed text is kept and
  the later debounce cannot restore an old folder or tag selection.

## Bulk tags and delete

- `BulkTags` and the delete confirmation are Solid dialogs over bounded avatar samples and operation ports. They
  compose the shared tag input instead of swapping an input inside another tree.
- Tag operations capture their prepared selection, run in order, and never publish into a later dialog.
- Selection preparation, streamed bulk operations, progress notifications and character/persona side effects stay in
  the legacy code. Watched avatars come from the current answer and the resident store, never the row DOM.
