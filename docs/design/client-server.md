# How pages and the server communicate

The app is used from phones on mobile data: high latency, low bandwidth, and connections that drop. Pages and server
communicate so that both cost as little as possible.

## Rules

- **At most one trip per user action, and none when the device has what's needed.** What depends on an earlier answer is
  sent together with the question it depends on.
- **Nothing is sent twice.** A device keeps what it got, across reloads, and gets only what is new or changed.
- **Only what is shown is sent.** Except that text of what is likely needed next may be sent ahead; pictures are not.
- **Changes show at once.** They are pending until the server confirms them, stay pending without a connection, and are
  undone, with a message, if the server refuses them.
- **The server doesn't encode or decode stored data to send it.** Not JSON. Stored bytes go out as they are; compression
  is a last step, for slow connections only.
- **A chat is loaded whole,** newest messages first, once per device.

## Operations

Every operation is separate, small and has a name. Operations aren't combined into larger ones for a page's sake, and a
page doesn't get operations made for it: it combines general ones. The same operations serve other pages, scripts, and
systems users add, such as stat trackers, which the server doesn't know about.

- **Each is defined once and reachable two ways:** over the app's connection, and as its own HTTP endpoint for scripts
  and anything else. Both run the same code with the same checks. The app itself uses only the connection.
- An operation may take, as an argument, the answer of another one sent with it ("the rows of whatever this view
  finds"). The server fills it in. Such references are only valid among operations sent together; everything that lasts
  is named by its id, so nothing is lost with a connection.
- "For each" is a read per item. The store makes that as cheap as one read of all (`engine/CONTRACT.md`).
- There are no conditions or other logic in what is sent. A question is asked so that it has an answer for every kind of
  thing: a character has no members, rather than "if it is a group". Where something has to be decided halfway, the
  decision is an operation of its own on the server.
- Changes that belong together are one operation, so that all of them happen or none.

## Connection

One connection per window carries operations, answers and changes, both ways.

- **Every change a page asks for has an id** the page makes. Sent again after a lost connection, it isn't done twice, and
  gets the answer it got the first time. A page never reports a failure for something that was done.
- **Resuming:** the device says which versions it has, by hash, and the server sends what differs. A hash can stand for
  many things at once, as a block of messages does ([chat-page.md](chat-page.md#reading)), so saying it stays small. A
  position in the store's log would say it in fewer bytes, but a device that keeps some chats and not others has no one
  position up to which it has everything.
- **A silent connection is noticed** by both sides and replaced without the user doing anything.
- An answer to a change never arrives before the change itself is in what the page shows.

## What stays from the current protocol

`packages/protocol`, `packages/server-ui`, `packages/page`:

- The server knows exactly which reads a commit affects, from any writer (`store.watch`, watched snapshots).
- Things are kept once per window and referred to by views; only changed fields and list edits are sent.
- Shared documents: edits to the same text are merged, with undo on the server.
- Pages reach the server only through `AppClient`.
- What a window shows (its tabs) is state on the server.

## Order

1. One connection with ids for changes and noticing silence, under the current views, actions and queries. Each also gets
   its own HTTP endpoint for scripts, in place of `POST /api/ui/action` and `/api/ui/query`.
2. What a device keeps across reloads, and resuming from what it has. Built for chats.
3. Operations that use each other's answers.
4. Pending changes for the whole page, not control by control.
5. Stored bytes sent as they are, with the store's new layout.

Pages move from views made for them to general operations when each is rebuilt, the character list first.
