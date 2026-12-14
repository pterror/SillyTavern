# packages/: the new code

Everything here replaces old code under `public/` and `src/`, one area at a time; an area's old module is deleted in
the commit that lands its replacement. Read this before reading old code: old code shows what a feature does, never
how new code is shaped.

## The shape

- **The server owns state; the page draws it.** The page keeps no copy of anything it could compute or that the
  server stores. It holds what the server sent for the views it shows, and nothing else.
- **One HTTP endpoint per operation**, never a combined dispatch. Today `server-ui` serves every area's actions
  through `POST /api/ui/action` and its reads through `POST /api/ui/query`; both are to be replaced.
- **The page sends what the user did**, never the state it leads to. Everything the operation changed that the
  window shows is pushed on the window's stream, first the views its result names its own (what shows the operation
  done); the answer names the push after which the window shows them. The user's other windows are pushed the same.
- **A window is sent what its views need minus what it holds** (`docs/design/tabs.md`, "View model"): entities,
  marked by the reader with `entity()`, are held once per window whatever reaches them; a push sends the fields whose
  hash changed and a list's keyed edits. Nothing is sent twice.
- **Showing something is an operation too**: opening a view pushes it. A view changed by something else (another
  tab, a write made through old code, a commit that wrote a store key its last read depended on) is pushed to the
  windows showing it.
- **No event bus.** Being told about a change is a watch on the store.
- **A caller that isn't a tab reads** (a script): the read answers from the user's data alone, opens no view, and the
  server holds nothing for it.
- **A long view can be read in parts** (its reader an async iterable: what's needed first, then the rest): each part
  is pushed as it is read, a `patch()` part merged into what came before; a part of a read older than one already
  shown is dropped.
- **Every read of a view has a version**, its time: a copy kept across reloads is a view last seen, by its version,
  shown until the server's is here, never instead of it (the alternatives list keeps lists seen in IndexedDB).
- **What a tab shows is server state** (its session, its current chat), so a view can depend on it and the server
  can push it when it changes. Tabs are independent.
- **An open chat's body loads whole**, never lazily: "never lazy what the actual fuck" (owner, 2026-09-27).
- **Identity is never display text.** Things are named by ids; a name is only shown.
- **Optimistic updates**: a person's own edits (tags, toggles, renames) show at once and are undone, with a visible
  "not saved" state, if the server refuses. Search filters what's loaded at once, then shows the server's ranked
  results; search in personas, group members and tags is server search, ranked like the character list.
- **New code never imports old code.** Where an area needs something only old server code does (a chat's state, a
  file write), the area declares an interface for it and the server's wiring passes old code in. Old code may
  import new code; the arrow only points that way.

## Packages

The core is what every area builds on; each area is a package of its own, the way an extension would be one. An area
reaches the core and nothing else (`st/declared-imports` holds it to its package.json): never another area, and never
old code. What an area needs that the core doesn't give is a gap in the core, not a reason to reach across.

- `protocol`: what an action and a view are, as schemas both sides use (the server validates every action with them).
- `server-ui`: the server side: the area registry, the tabs and what each shows, what each window holds, pushes.
- `page`: the page's core (Solid): the client (the one module that talks to the server), the context, layers.
- `areas/<name>`: an area: `protocol.ts` (its actions and views), `server.ts` (its area for `server-ui`, with the
  ports old code implements), `page/` (its surfaces and the stubs over them, exported from `page/index.ts`).
- `ui`: the page's entry: mounts each area's surfaces in the old page's containers (compiled by vite-plugin-solid).
  The server's side of the same is `src/ui-wiring.js`.
- `serve-ui`: builds `ui` and the old page's libraries (`/lib.js`, `/live-editor-lib.js`), takes their build from
  CI's release for the source (built here only for unreleased source), and serves it.
- `lint`: the rules that keep this shape (see `lint/config.ts`).

## Checks

`bun run check:packages` (format, lint, strict types) and `bun run test:packages`. The pre-commit hook runs both;
nothing here is allowed a known failure.
