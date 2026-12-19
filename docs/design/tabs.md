# Tabs

The main area holds tabs, as VS Code's editor area does: each tab shows a chat or a page; several chats can be open at
once, each generating independently.

## Model

- A window is one browser tab of the app, identified by its home session (`st:tab-session`,
  `public/scripts/tab-session.js`).
- A tab is one entry in the window's tab list, with its own server session. The server keeps a session's place in
  each tree and its history, so a chat tab is a view of one tree at one place, with back and forward.
- A chat tab's session points into a tree (`session_pointer`, `engine/src/store/sessions.rs`). Its title is the tree's
  name.
- A page tab hosts an area's surface (Recent history, Backgrounds, settings, the character editor, ...). Page tabs
  aren't bound to chat tabs, and their titles name no chat. A page that acts on a chat acts on the chat tab the user
  was in last (the window's `lastChat`), unless it targets another: the level slider names the chat tab and offers a
  picker of the window's chat tabs (`tabs.target`); the target holds until the user picks again or its tab closes. No
  page is limited to one tab: opening a page focuses a tab already showing it, and "Open another tab of this page" (the
  tab's menu, the palette; `tabs.openPage` with `new`) opens another, with its own session and state. A page that
  edits a thing is titled after the thing's label ("Look · Rogue", "Worlds · Eldoria"): its area's `subject`, read from
  the page's stored state, so the title follows renames.
- A page tab has its own session, by which its area keys the page's state (`ViewContext.session`). That state is the
  tab's (`sessionState`, `packages/server-ui`), server state like the rest: stored with the session
  (`src/tab-states.js`), held while the tab is shown and written through on each change, deleted with the session and
  copied with a duplicated window, so a reload restores it. In-progress read state (a hover card, a picker's results,
  the last read's answer) stays in memory and is dropped with the tab's connection. A page acting on a chat tab acts
  for its session (`ViewContext.actsFor`, `chat`): the chat place, the tab-level settings and chat edits are that
  tab's. The server learns which from the window's tabs (`sessionsOf`, passed to the stream's `attach` and again on
  every change); a view following a chat also follows it in the tabs acting for that chat tab.
- An area declares its page (`PAGE`, `PageSpec`) and whether it acts on a chat. Opening sends `tabs.openPage` from the
  requesting tab, then the area's own action (what to show) in the page's session. A surface's tab is its
  `TabContext`'s; the old page's surfaces (its drawers, menus and dialogs) belong to the chat tab and act for its
  session; tabless surfaces (the top bar, the palette) open from the tab the window shows when the input is handled.
- Showing a tab, the chat tab included, makes it visible: whatever covers the main area gives way, as a command
  palette closes once it runs a command. Light-dismissed popovers close, unpinned drawers close, and so does a pinned
  side panel lying over the main area (shown fullscreen). A modal dialog belongs to the tab it was opened in (a page
  tab's are drawn in its body or requested from it; the old page's belong to the chat tab): switching away hides it,
  and showing the tab again shows it again, unanswered (`parkTabDialogs`); a dialog opened since the switching input
  stays. A tab is shown by the strip's input, as it is handled, or by opening a chat (`tabs.open`) or a page, once its
  tab is active.
- No tab is permanent. An empty tab ("+" at the strip's end, or the "New tab" command) shows the launcher: "new chat
  with…", the keys that open things, and recent lines across all trees with pin, rename and delete. A window with no
  tabs shows the same. The launcher is drawn in the window's own session, so an empty tab has no session and stores
  nothing; opening something from it (a chat, a recent line, a page) turns that tab into it in place, like a browser's
  new-tab page. There is no welcome screen, no temporary chat and no assistant fallback.
- Pinning a tab (its menu, the palette) only keeps it open on bulk closes (close others, to the right, all); closing
  it alone still closes it. It keeps its place and look, plus a pin mark.
- The character list is a page (Characters), opened from the rail like other pages, in any number of tabs. The
  character editor is a page.
- Each settings drawer becomes a page in its tab's own session, with its fields as cascade settings edited through
  the level slider; its old markup and saves are deleted when it lands. What the page needs that the old page still
  owns (the image cropper, the text box's reader, editor and count, the expanded editor, the chat's messages) it gets
  as ports until that part moves to a page too.
- Personas (`packages/areas/personas`): the persona in use is the setting `persona`, stated along the cascade like any
  other, so picking one states it at the slider's top, where it can be undone; the lock buttons (default, character,
  chat) and auto-lock are the slider's levels, and a character or group states at most one persona. Upstream's default
  persona is read as the user's statement, a connected persona as its owner's (the first of several), a chat's locked
  persona as the chat's. The chat tab sends messages as the persona it resolves (`personas.inUse`), with no change
  notice: the page shows it.

### Opening

- A plain click on a character or a recent line opens it in the preview tab, reusing it if there is one. The preview
  tab keeps its session's back and forward history. Typing in it or double-clicking its title makes it permanent; the
  next plain click gets a new preview tab.
- Ctrl, Alt or middle click opens a new permanent tab.
- Each group has at most one preview tab, its title in italics (`Tab.preview`, kept with the window). A plain open
  (`preview` on `tabs.open` and `tabs.openPage`) puts what it opens in the place of the group's preview tab, which
  closes, unless it is opened from an empty tab, which turns into it. A page's plain open of the page its preview tab
  shows keeps that tab and its session. Pinning, moving or splitting a preview tab makes it permanent too.
- A page that edits a thing opens on it by its key (`tabs.openPage` with `subject`, the key its area's `subject`
  gives): a tab of that page already on it is shown, else it opens by the rules above. Without a key, the tab of the
  page the user was in last is shown.
- Opens other than a click on a thing (the rail, the palette, code) give permanent tabs.
- While the window has one chat tab (stage 6), every chat opens in it, whatever the click: a modifier makes it
  permanent instead of opening another. A page's plain open never replaces the chat tab: the chat tab becomes
  permanent and the page takes the preview.
- A tree already shown in a tab focuses that tab. Two tabs may show one tree ("open in new tab" forks the session,
  `forkSession`); each has its own place.
- A new chat tab copies the opener's tab-level settings statements (`copyTabStatements`), and opens right of it. A new
  page tab copies them only from a tab of the same page ("Open another tab of this page"); otherwise it starts from the
  levels below the tab.

### Closing and deleting

- Closing a tab activates its right neighbor, else its left; closing the last leaves the window with none.
- Closing a chat tab deletes its session unless the session is named; its places stay in Recent history. Pages stay
  open; those that targeted it act on the chat tab the user was in last.
- Closing a tab doesn't stop its generation: the reply belongs to the tree and is stored at its anchor.
- Deleting a character's or group's tree closes every chat tab on it, in every window. A delete inside a tree moves
  sessions up to the parent (`SubtreeDelete`), so the tab stays.
- Deleting what a page edits (its `subject`: Look's thing, Worlds' open world) closes its tab, in every window, shown
  or not, with its session and state. A subject is read through the store and reports `gone` once its thing is
  deleted; the tabs area re-reads every page tab's subject when a store change touches that read (`storeChanged`, as
  for views), so no delete path names the tabs it closes.

### Persistence

- The window's tab list, active tab and preview tab are server state, one library entity per window keyed by its home
  session, written by every tab action. Reload restores them. A window's changes run serially, each in its own reading
  (`engine/reads.js`), so each sees the previous one's writes, not what its request read earlier. Each tab's own state
  is an entity keyed by its session.
- A new window starts with one empty tab and the tab-level statements of the last-used window. A window stored in an
  older form is not read: it starts the same way. A duplicated browser tab forks every session in the list, so two
  windows never share a session; its page tabs get new sessions with their tab-level statements, and keep their
  targets.
- Windows not connected for 30 days are deleted with their unnamed sessions.

## Thin client

The server holds all state; a page renders the server's views and sends actions. Open panels, the editing set and
edit drafts, delete selection, overlays, expanded reasoning, failed and queued sends, logprobs, drafts, the tab list
and whether the mobile tab list is open are all server state, per session or per tree.

The client caches its open views, kept current by pushes; the cache is a copy of server state, not page state. Hidden
tabs keep their views open, so switching tabs fetches nothing.

### View model

A window is sent what its open views need, minus what it already holds.

- A view is declared by a spec: which entities, which of their fields, and for a list, which range (the line around a
  message, before or after it, with a limit). Its value is entity fields and lists of entity ids. Derived data (links,
  macro values, token counts, avatar URLs) are fields of the entity they belong to, computed on the server.
- The server keeps, per window, the hash of each (entity, field) value it sent. A push sends the fields whose hash
  differs, and list changes as keyed edits (ids kept, inserted, removed). A hash changes exactly when the content does,
  regardless of what the store does to its records, so nothing else needs a version. The client keeps one store of
  entity fields per window, shared by its tabs.
- A view's read records the store keys it read. A commit re-reads the views whose read set it touched and no others;
  areas don't wire their own push triggers.
- On connect the client reports the hashes it holds (none after a reload), and the subtraction sends what's missing.
- The page asks for a range anchored at a message as the user scrolls; the scroll position itself stays in the page.
- No chat view reads a card: it reads the name, the avatar, the shown greeting and how many others there are. The
  editor page reads the fields it edits.

Implementation (`packages/server-ui`, `packages/page/src/client.ts`, the wire format in `packages/protocol`):

- An entity is a record a reader marks with `entity(key, value)`. Its key fixes its fields: every read of one key gives
  the same fields, whatever view or session reads it, so per-session state (a group expanded, pages read) is a field of
  the view, not of the entity. A view of a session is itself an entity, `rootKey(session, view)`, with one
  field, `value`.
- A field is a record (its fields diffed one by one, recursively), a list of entities (keyed edits: the longest run of
  ids kept in order is kept, the rest dropped or inserted), or any other value (sent whole). Hashes are a Merkle tree
  over that structure, so an unchanged subtree is skipped by its hash alone. The server holds hashes and list ids per
  window, never values.
- A window's held state lives with its stream's connection. The connection sends nothing until the page reports what it
  holds and shows (`window.sync`: entity hashes, and per session its views and the old page's chat); then every push is
  computed against the held state and updates it, in stream order, so the page's copy equals the held state. An entity
  change names the hash it applies to; a page whose copy doesn't match (a push lost, an answer that raced the stream)
  reports what it holds again. An entity no shown view reaches is dropped on both sides.
- An action's answer carries no views: it names the push after which the window shows the action's effect (its own
  views are pushed first), and the client resolves once it has applied that push. Other changed views follow on the
  stream; the user's other windows are pushed the same way. An action's `changed` names only the views whose
  non-store state it changed; its `own` names the views showing its effect, however they were marked. A commit
  resolves only after the store's watchers are notified, so its changed views are marked before the action answers.
- A view read in parts sends each part's difference; a `patch()` part is merged into what the window holds. A part of
  a read older than one already shown is dropped.
- Read sets are the derived keys a read depended on (`engine/src/store/visits.rs`): a point get its key, found or not;
  a scan the part of its range it covered (all of it when it found fewer entries than its limit, else up to its last
  entry); an estimate its range. A snapshot records them as it is read, and a reading (`engine/reads.js`) keeps those
  of every snapshot it and the readings inside it took. Every publish of derived entries to the keyspace (a commit, a
  job's step, background folds, prunes and cleaning; a bulk load's run as "anything") tells the store's watchers
  (`store.watch`) the keys it wrote, and `ui.storeChanged` re-reads the shown views whose last read set holds one of
  them, and any view being read. Keys are as fine as the records allow: an entity's fields, a tree's messages and
  places, an index's range as far as the read went. Non-store state marks its views where it changes: an area's own
  session state by its action's `changed`; old-route writes (settings, presets), model lists and a worldbuilding job's
  loops by `ui.changed` in the wiring. A view derived from another view's read keeps no copy: it reads again (a swipe
  list's counts and matches read its rows).
- An entity's key carries what its fields depend on besides the thing it is (`contextKey`): a swipe row is keyed by the
  list's target and the tab's chat (its place, card, the open chat's openings and its macros' scope follow from them),
  a worldbuilding card by its occurrence (its path of entry ids through the grouping, not a place in the list) among the
  cells of one read (world, grouping, sort, layout with its text length, filter, the board cell's axis items, and
  whether the shown view's rows show tokens). A key names content, never a place: a cell carries no rank, the order of
  a list's ids is its place, so inserting or moving an entry sends a keyed edit and nothing for the cells it shifts.
- Not built yet: a range as a view parameter. Recent history's range (pages read, groups expanded) is its session's
  area state, set by actions; `chat.line` is the first view that needs a range anchored at a message.

Target: selecting a message sends the new place and the messages newly in range; opening a chat sends the visible part
of the line. Currently select resends the whole line (18 KB), and the open answer for a large character carries the
card about 2.7 times over, every alternate greeting included (1.6 MB).

Target: the engine reads a range of the line from a message without walking the whole path; currently `path` always
returns it whole.

A page holds only what can't live on the server:

1. The window's home session id, which identifies the window to the server (sessionStorage, per browser tab).
2. Scroll offset and whether the view follows the end: geometry that changes with every layout.
3. Focus, caret and selection ranges.
4. IME composition, which writing would commit or break.
5. Text typed since the last write: `client.write` keeps at most one request in flight per key and sends only the
   newest value, flushed on blur, hide and before an action that uses it. No timers.
6. The responsive breakpoint and pointer type.
7. Gestures and animations in progress.

Whether a hidden tab keeps its DOM or rebuilds it from cached views is decided by measurement. A memory problem is
fixed where the memory goes (for example, rendering only the visible part of a long line), not with a tab cap.

## Transport

Each window has one stream carrying every tab's pushes, each push tagged with its session (`ViewPush.session`).
Browsers use HTTP/2 only over TLS, and most installs are plain-HTTP localhost or LAN, limited to about 6 HTTP/1.1
connections per origin across all browser tabs: a stream per tab, or an open response per generation, would starve
the page.

## Generation

The server builds the prompt, calls the backend and stores the reply at its anchor; most backends keep generating
when the requesting page disconnects (`detachFromResponse`, `createGenerationRecord`). Kobold classic and NovelAI
abort and lose the reply.

A generation becomes a job owned by no response: its text goes to the session's `chat.reply` view as patches, and the
reply is stored at the anchor. Group turns, auto mode, auto-continue, auto-swipe and the tool-call loop are steps of
the job. A tool only the page can run appears in the view and is answered with an action. Every backend path goes
through the same sink, so none aborts on disconnect.

## Chat area

`packages/areas/chat`, all state per session unless noted:

- Views: `chat.place`, `chat.line` (message ids in the requested range of the line), `chat.openings`, `chat.state`
  (author's note, CFG, chat lore, persona per chat), `chat.box` (draft, per tree), `chat.reply`, `chat.ui` (editing,
  selection, overlays, expansion, panels).
- Actions: navigation (`chat.goTo`, `chat.step`), generation (`chat.send`, `chat.generate`, `chat.stop`,
  `chat.swipe`), editing (`chat.edit.*`), structure (`chat.select.*`, `chat.delete`, `chat.cut`, `chat.graft`,
  `chat.bookmark`), `chat.box.write`, `chat.setState`, `chat.ui.*`, `chat.retrySend`, `chat.discardSend`,
  `chat.toolResults`.
- `ChatView` and `ChatBox` are Solid components, one per chat tab, rendering these views. Text drawing and editing
  come from `public/scripts/chat-text/*` as ports.

## Layout

A window has four areas: the main one, and a left, right and bottom one along its edges, the bottom one under the main
area only (`packages/areas/tabs/layout.ts`, kept as the window's `areas`). Each area is a tree of groups and splits, the
same code for all four: a group is a tab strip over the body of the tab it shows, a split puts groups side by side or
one over another, each with its share. A tab is in one group. The window's active tab is the one shown by the group the
user was in last (`focus`); input in a group, or showing one of its tabs, makes it that group. A tab's menu and the
palette move it to another area, or split it into its own group beside its group; a tab dragged onto another group's
strip moves there. A group left with no tabs is removed, its split's other children taking its share; the main area
keeps its last group, which then shows the launcher, and a side area with no tabs isn't drawn. A side area holding
tabs can be hidden and shown again with its tabs (the palette), and resized by its edge toward the main area; splits
resize by the handles between their children. A page opens in the area its tab was last opened or moved to in the
window, else the one its area declares (`PageSpec.area`), else the main one; opening a page shows the user's
last-used tab of it, if any. The chat tab stays in the main area while the old page draws the single chat (stage 6):
its body moves to whichever group holds it. A new window keeps the last one's side-area sizes and page placements,
with one empty tab.

The actions are one set, the command registry (`packages/page/src/commands.ts`), and every surface is a view of it.
Each page has an "open" command and an "open in a new tab" one, with its label and icon. The rail along the window's
left edge (a bar along its bottom at narrow widths) shows the pages' "open" commands, the palette's at its end: an
entry is lit while its page is visible; a click on it hides a side area showing the page, else shows the user's
last-used tab of it, else opens it; a middle click, or one with Ctrl, Cmd or Shift, opens another tab of it. The chat
menu (the button left of the chat box) lists the commands placed in it (`Command.menus`), by group. The rail and the
drawer bar each take space at their edge (`--railWidth`, `--railHeight` in `public/style.css`); the remaining drawers
stay in the drawer bar.

The side panels have their own width (`--sidePanelWidth`, a quarter of the space between the drawer bars: what the
default chat width leaves at each side). An unpinned side panel is transient (a click outside closes it): it lies over
the main area (`#sheld`, the tab strip over the active tab's body), so nothing under the pointer moves as it opens or
closes. A pinned one takes its space, like VS Code's side bar: the main area spans the space between the
drawer bars less the pinned side panels open beside it (`--mainAreaInsetLeft`, `--mainAreaInsetRight`,
`public/css/tabs.css`; `--mainAreaLeft`, `--mainAreaRight`, `--mainAreaWidth` in `public/style.css`). A side panel
shown fullscreen covers it instead. The side areas take their space beside the main area too (`--layoutLeft`,
`--layoutRight`, `--layoutBottom`), past the pinned side panels. The chat width setting (`--sheldWidth`) sizes only the
chat tab's body (`#chat_tab`), the chat's column: centered in its group and no wider than it. The chat column's
variables (`--chatColumnWidth`, `--chatColumnLeft`) still assume it is centered in the main area; a split of the main
area breaks this for what they place (the top bar). A drawer bar along the top or bottom edge lies over the chat's
column, and drawers dropping from any drawer bar are centered in the main area, so they move with it as a side panel
is pinned. Floating windows
that open in a side panel's place (the floating prompt, CFG, logprobs, zoomed avatars) take its width. Drawers and
floating windows lie over the main area in either drawer mode: stacked drawers (`body.stackedDrawers`,
`public/scripts/drawer-stack.js`) order the drawers and floating windows among themselves only, and the main area is
no layer of that stack. With the theme setting `clip_behind_overlays` (`body.clipBehindOverlays`), in either drawer
mode, whatever lies behind a drawer, floating window, popover or dialog is clipped where the overlay paints, the main
area included (behind them all), so a transparent overlay shows the window background instead of what it covers. Below
1000px the side panels and the main area each fill the window.

## Mobile

At the 1000px breakpoint the strips become one header button (active title, count, status) that opens the tab list,
every area's tabs under the area's name. Only the active tab's body is drawn, in the main area; side areas and splits
aren't drawn but are kept for a wider window. The breakpoint is page state (CSS); whether the list is open is window
state (`tabs.showList`), and making a tab active closes it, as picking from a menu does.

## Window background

The window background is what its active tab resolves (`backgrounds.shown`, read in each tab's session): an empty
tab's (the window's own session), a chat tab's, or for a page acting on a chat tab, that tab's. A background is the
`background.*` settings, held and resolved like every other setting; the Backgrounds page draws the settings panels'
level slider, with its range in the page tab's own view state, and writes a pick where the settings panels write in
that range; a background the range's top level states can be undone there. A chat's own images are listed beside the
library's.

A tab shows a spinner while its reply streams, a dot when a reply finished while it was hidden, and a red mark on
failure.

## Stages

Each stage leaves the app working. Old and new never run side by side; the only bridges are the reply renderer in the
old page (stage 4, gone in 6) and old code's requests following the active tab (stage 1, gone in 8).

0. One stream for several sessions: tagged pushes, `createWindow` with a client per session, `client.write`,
   `TabContext`. Nothing visible changes.
1. Tab strip, Home (Recent history with pin, rename, delete), one chat tab holding the old chat. Deletes the welcome
   screen, temporary chats, the assistant fallback and close-chat.
2. Recent history, Backgrounds, Usage stats, Help, Name styles and Worldbuilding become page tabs. Mobile tab list.
   The window background follows the active tab.
3. The view model in `packages/server-ui` and `packages/page` (specs, per-window hashes, keyed list edits, read
   sets), with the existing views moved onto it, and range reads of the line in the engine. Then per-chat settings
   and per-session UI state become `chat.state` and `chat.ui`. Persona per chat is resolved on the server.
4. Generation as a server job pushed to `chat.reply`, with its orchestration; Kobold classic and NovelAI join the
   common path.
5. `ChatBox` in Solid, drafts written through `client.write`.
6. `ChatView` in Solid. Deletes the old message rendering, `chat-store.js`, `CHAT_CHANGED` and the old chat routes.
7. Several chat tabs, preview tab (built: one per group, see "Opening"), status indicators.
8. Settings drawers and the character editor as page tabs; the stream moves to `/api/ui/stream`; the active-tab bridge
   and the drawer code go.

Rejected: one live chat whose state is swapped on tab switch (background tabs can't stream, and every switch must
save and restore every piece of state); a tab cap (it hides a memory cost instead of fixing it); page-side drafts in
localStorage (drafts are server state).
