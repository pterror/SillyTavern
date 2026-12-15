The Solid results and pagination surfaces draw the latest answer from the existing character repository. Its cache,
background refreshes, saved-view pins and query protocol remain in place during this presentation migration.

`public/scripts/character-list.js` bridges filter and page requests to that repository, presents its answers, and keeps
the existing scroll and unread-progress behavior. Rows receive plain tag and group-avatar snapshots; Solid owns
those children, including chip expansion. There are no separately mounted row-chip roots or avatar decorators.

Group member and candidate rows and their pagination are Solid surfaces too. `group-chats.js` supplies repository
answers and membership actions through explicit ports. The member popout renders the same member view through its
own Solid tree, with unique controls and automatic disposal; it never clones rendered HTML. Query request counters
reject late answers, and current row tag IDs participate in retention and cross-tab rereads, including hidden and
overflow tags.

Group settings, avatar previews, creation/edit actions and the missing-member report are Solid surfaces over plain
snapshots and explicit ports. Reply strategy and generation mode use the shared Interact select. Draft values,
including join templates and custom avatars, live in data; creation reads that draft rather than form controls.
Self-response visibility follows strategy data, with no CSS dependency on native options. Missing members stay in
the group until the server confirms removal, and the report appears in both the main list and its popout.
Session changes dispose template widgets and reset action state; ordinary snapshots retain focused fields.
The existing shared text reader/editor is an explicitly mounted widget with cleanup for readers, editors and late
loads. Avatar cropping and group confirmations are Solid dialogs. The crop dialog mounts Cropper directly and
destroys it on confirmation or cancellation; confirmation stays disabled until the crop rectangle is valid.

The UI composes the shared tag input and assigned chips into the group editor. Group tag IDs and expansion state
live in data, and draft assignments stay separate from the chat open behind a new group. Late tag lookups cannot
assign into another editor session. Draft IDs participate in retention and follow tag deletion/merges; renamed tag
definitions republish chips, including hidden and overflow tags. Creation captures draft assignments before its
request and saves them to the new group's ID. There are no group tag host replacements or chip scans.

Chat lore and external-media preferences are a separate Solid component over scoped data intents. The lore selector
reads the worldbuilding area's live names through UI composition, supports None, and has an explicit Open action.
Both controls are available for the editor's active group chat. Media preference changes capture the group's ID and
await persistence before reloading its chat, so an immediate page reload keeps the choice. The More dropdown and
the group's delegated lore/media popup controls are removed.

Group search and tag-filter controls are Solid surfaces over explicit search, tag, favorite and clear intents.
Queries read filter data rather than input values or rendered chip classes. Each group's two lists have independent
search text and filter snapshots, and each bar has distinct control IDs. Saved selections stay in the existing
account storage. The bars read used tags from the server, including tags absent from the page's resident character
cache; a partial character cache never determines which filters exist. Each surface owns its visibility observer.
Filter changes invalidate pending list answers immediately, and opening another group cancels queued search work.

Rows dispatch character, group and folder activation through data ports. Bulk selection keeps its query/range
representation in the existing selection model, and Solid renders its checkboxes, count, toolbar and selected rows.
Page notifications publish data; they never install row listeners, inject controls, or paint classes. Bulk commands
use the shared command registry and menu, and touch users can use the visible selection and Actions controls.
There is no long-press handler. Group activation takes the full group from the presented query answer before
opening it, so a row does not depend on a separate resident group cache.

Bulk tag editing and delete confirmation are Solid dialogs over bounded avatar samples and explicit operation
ports. The UI composes the shared tag input rather than replacing an input inside another rendered tree. Tag
operations capture their prepared selection, run in order, and do not publish into a later dialog. Selection
preparation, streamed bulk operations, progress notifications and character/persona side effects remain in the
legacy wiring; watched avatars come from the current answer and resident store, never the row DOM.

The search pills, sort picker, tag filter bar and saved-view picker are also Solid surfaces. `character-list.js`,
`tags.js` and `saved-views.js` keep the query, persistence and tag-management intents, and publish snapshots
through each list's controls (`characterLists.mount`). Components receive those snapshots and injected actions;
they do not fetch or read storage. Folder breadcrumbs are a Solid navigation surface over selected folder filters,
using shared tag chips and ID-based removal intents. Back navigation uses the same ordered folder data, never
rendered DOM. Snapshot updates preserve the focus of surviving controls, and an empty selection removes the
navigation surface. Explicit navigation and filter changes consume any queued search edit first, preserving typed
text without letting the later debounce restore an old folder or tag selection.

The nine character text fields use Solid controls, previews, draft recovery and editor hosts. The coordinator
keeps authoritative values and publishes explicit editing, saving and owner snapshots. Hidden textareas mirror
those values for existing form/export integrations; native outside writes enter through the compatibility input
boundary. Readers and editors have explicit cleanup, and late loads cannot paint a later owner's field. Expanding
a field relocates its existing form panel into a Solid layer, preserving the live editor and cursor; restoration
removes the layer and returns the panel. Character tags likewise use independent draft IDs and composed input,
assigned-list and passive-preview surfaces.

Chat overrides use a composed native dialog over three local prompt states. Inline and expanded editors share those
states; removal confirmation clears drafts and active edit sessions. Confirm returns values to the metadata owner,
while cancellation discards them. The coordinator captures the chat and metadata identity before opening the dialog
and rejects a result after either changes. No override template, hidden textarea or DOM scan supplies its values.
