# character-browser

Solid UI for the character list, group editor and their controls. Data comes from the existing character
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

## Group editor

- Member and candidate rows and their pagination are Solid. `group-chats.js` supplies repository answers and
  membership actions through ports.
- The member popout renders the same member view in its own Solid tree, with unique control ids and automatic
  disposal; it never clones rendered HTML.
- Request counters drop late query answers. Current row tag ids count for retention and cross-tab rereads, including
  hidden and overflow tags.
- Group settings, avatar previews, create/edit actions and the missing-member report render from snapshots and
  ports. Reply strategy and generation mode use the shared Interact select.
- Draft values, including join templates and custom avatars, live in data; creation reads the draft, not form
  controls. Self-response visibility follows strategy data, with no CSS dependency on native options.
- Missing members stay in the group until the server confirms removal. The report shows in both the main list and
  the popout.
- A session change disposes template widgets and resets action state; ordinary snapshot updates keep focused fields.
- The shared text reader/editor is mounted explicitly, with cleanup for readers, editors and late loads.
- Avatar cropping and group confirmations are Solid dialogs. The crop dialog mounts Cropper directly and destroys it
  on confirm or cancel; confirm stays disabled until the crop rectangle is valid.

### Group tags

- The editor composes the shared tag input and assigned chips. Group tag ids and expansion state live in data.
- Draft assignments are kept apart from the chat open behind a new group. Late tag lookups cannot write into another
  editor session.
- Draft ids count for retention and follow tag deletes and merges; renaming a tag republishes chips, including hidden
  and overflow tags.
- Creation captures draft assignments before its request and saves them under the new group's id. No group tag host
  replacement or chip scans.

### Group search and filters

- Search and tag-filter bars are Solid, driven by search, tag, favorite and clear intents. Queries read filter data,
  not input values or chip classes.
- Each of a group's two lists has its own search text, filter snapshot and control ids. Saved selections stay in the
  existing account storage.
- The bars get used tags from the server, so tags missing from the page's resident character cache still show; a
  partial cache never decides which filters exist.
- Each bar owns its visibility observer. Filter changes invalidate pending list answers at once, and opening another
  group cancels queued search work.

### Chat lore and media (`GroupConnections`)

- A separate Solid component over scoped data intents, available for the editor's active group chat.
- The lore selector reads live names from the worldbuilding feature through UI composition, supports None, and has an
  Open action.
- A media preference change captures the group id and waits for persistence before reloading the chat, so an
  immediate page reload keeps the choice.
- Replaces the old More dropdown and the delegated lore/media popup controls.

## Character text fields

- The nine character text fields use Solid controls, previews, draft recovery and editor hosts. The coordinator holds
  the authoritative values and publishes editing, saving and owner snapshots.
- Hidden textareas mirror those values for existing form/export code; native outside writes come in through the
  compatibility input boundary.
- Readers and editors clean up explicitly, and a late load cannot paint a later owner's field.
- Expanding a field moves its existing form panel into a Solid layer, keeping the live editor and cursor; collapsing
  removes the layer and puts the panel back.
- Character tags likewise use separate draft ids and composed input, assigned-list and preview surfaces.

## Chat overrides

- A composed native dialog over three local prompt states, shared by the inline and expanded editors. Confirming
  removal clears drafts and active edit sessions.
- Confirm returns values to the metadata owner; cancel discards them.
- The coordinator captures the chat and metadata identity before opening the dialog and rejects the result if either
  changed. No override template, hidden textarea or DOM scan supplies values.
