# packages/: the new code

Code here replaces old code under `public/` and `src/`, one feature at a time; the commit that lands a feature's
replacement deletes its old module. Read this before reading old code: old code shows what a feature does, never how
new code is structured.

## Design rules

- **The server owns state; the page renders it.** The page keeps no copy of anything it could compute or that the
  server stores. It holds only what the server sent for the views it shows.
- **One connection per window**, a WebSocket, carries operations, answers and pushes both ways. The format is in one
  place, `protocol/src/wire.ts`; `protocol/src/link.ts` gets each message across once, whatever happens to the socket.
- **Each operation is also its own HTTP endpoint** for scripts, `POST /api/ui/<action>`, never a combined dispatch:
  defined once, the same code and checks. What a window shows (`view.*`, `chat.*`, `window.sync`) has none.
- **An operation is done at most once.** The page gives each an id and sends it again after a lost connection; the
  server remembers the id with the operation's first save. A feature declares in `saves` which of its actions save in
  several steps or outside the store: after a stop in the middle of one, the server can't tell how much was saved.
- **The page sends what the user did**, never the resulting state. Every view the operation changed that the window
  shows is pushed, the views named in its result first (those show the operation as done); the answer names the push
  after which the window shows them. The user's other windows get the same pushes.
- **A window is sent what its views need minus what it already holds**.
  Entities, marked by the reader with `entity()`, are held once per window however many views reach them; a push sends
  only fields whose hash changed, and keyed edits for lists. Nothing is sent twice.
- **Opening a view is an operation too**: it pushes the view. A view changed by anything else (another tab, a write
  through old code, a commit that wrote a store key its last read depended on) is pushed to every window showing it.
- **No event bus.** To hear about a change, watch the store.
- **Non-tab callers (scripts) can read**: the read answers from the user's data alone, opens no view, and the server
  keeps nothing for it.
- **A long view can be read in parts** (its reader is an async iterable: what's needed first, then the rest). Each
  part is pushed as it is read; a `patch()` part merges into what came before. A part from a read older than one
  already shown is dropped.
- **Every read of a view has a version** (its time). A copy kept across reloads is shown, by version, only until the
  server's arrives, never in place of it (the alternatives list keeps lists in IndexedDB this way).
- **What a tab shows is server state** (its session, its current chat), so views can depend on it and the server can
  push it when it changes. Tabs are independent.
- **An open chat's body loads whole**, never lazily: "never lazy what the actual fuck" (owner, 2026-09-27).
- **Identity is never display text.** Things are referenced by id; names are only displayed.
- **Optimistic updates**: a user's own edits (tags, toggles, renames) show immediately, and are reverted with a
  visible "not saved" state if the server refuses. Search filters loaded items at once, then shows the server's ranked
  results; search in personas, group members and tags is server search, ranked like the character list.
- **New code never imports old code.** When a feature needs something only old server code does (a chat's state, a
  file write), the feature declares an interface and the server wiring passes old code in. Old code may import new code;
  the dependency only points that way.

## Packages

Every feature builds on the core; each feature is its own package, as an extension would be. A feature may import only the
core (`st/declared-imports` enforces this against its package.json): never another feature, never old code. Something
a feature needs that the core lacks is a gap in the core, not a reason to reach across.

- `protocol`: schemas for actions and views, shared by both sides (the server validates every action against them).
- `server-ui`: the server side: feature registry, the windows' connections, tabs and what each shows, what each window
  holds, pushes.
- `page`: the page core (Solid): the client (the only module that talks to the server), context, layers.
- `kit`: the only code that draws elements: components, layout, tokens and the stylesheet. A package on the kit's
  JSX (`tsconfig.app.json`, listed in `packages/ui/vite.config.ts`'s `kit({ app })`) can name only kit components, and
  every text it shows is a `Text` (`@st/protocol/text`).
- `features/<name>`: one feature: `protocol.ts` (its actions and views), `server.ts` (its `server-ui` feature, plus the ports
  old code implements), `page/` (its surfaces and the stubs over them, exported from `page/index.ts`). A feature's
  surfaces on the kit's JSX ahead of its `page/` are in `page-kit/`; settings' drawer panels, still on the old JSX until the
  drawers go, are in `settings/drawer/`. Tests of code on the kit's JSX are in its `test/`, mounting it from outside.
- `ui`: the page entry: mounts each feature's surfaces into the old page's containers (compiled by vite-plugin-solid).
  The server-side counterpart is `src/ui-wiring.js`.
- `serve-ui`: builds `ui` and the old page's libraries (`/lib.js`, `/live-editor-lib.js`), downloads the build from
  CI's release for the current source (building locally only for unreleased source), and serves it.
- `lint`: the lint rules that enforce this design (see `lint/config.ts`).

## Checks

`bun run check:packages` (format, lint, strict types) and `bun run test:packages`. The pre-commit hook runs both; no
known failures are allowed here.
