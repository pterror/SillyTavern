# The chat page

How the first version of the new chat page works. The model is in [data.md](data.md), the connection in
[client-server.md](client-server.md), tabs in [tabs.md](tabs.md).

## Built so far

Chat tabs show the new page, `packages/features/chats/page`: `messages.ts` reads a chat from the device and the server,
`model.ts` holds what one tab shows and can do, `actions.ts` the actions and where they have controls, `Chat.tsx` and
`Message.tsx` draw. All of the server's side is there.

Not built: who joins and leaves, lorebooks and settings from a point on, branches and moving between chats, export, and
the rest of the old menu. The old chat is hidden but still loaded: old code for replies, groups and extensions works
on it.

## Settled with the user

- A chat isn't a thing of its own. There are points in a history; a chat is the line from a point back to the start.
  A tab holds a point. A character isn't a container of chats.
- Everything one can do is an action with a name and something it acts on. Buttons, keys, menus and the command palette
  refer to actions, and the user chooses which get which. This is part of a fully general UI and scripting, which isn't
  designed yet: nothing here may stand in its way, so no action lives in a button.
- Opening a character and going to the last point with them are two actions. "Open" is kept for the place a character
  (a moment, a lorebook, an entry, a tag) will have.
- An unfinished edit is a draft: it survives a reload, shows on other devices, and changes the message when finished.
  A plain edit is in place.
- Any character can join or leave at any point; nothing is made for groups.
- An open chat loads whole, newest messages first, and is kept on the device.
- Several chats can be open in tabs. Selecting messages highlights the lorebook entries they brought up.
- No long press, and no bars that slide out as drawers. Timers, ids and token counts are always in the page, hidden
  with CSS.

## Our choices

Easy to change.

- **Temporary:** a click on a character goes to the last point with them, because the place a character opens to doesn't
  exist yet. Only the character list's default names that action; nothing else may rely on it.
- What a point changes (who is present, a note, a lorebook, a setting) will show in one general way for all kinds. It
  isn't built. The page draws a list of rows; messages are one kind of row, so these can be another.
- Deleting acts at once and offers Undo (`bin.undoMessages`), which restores from the recycle bin and puts a message
  taken out of the middle of a line back in its place.
- A message's buttons show while it is pointed at, focused or tapped, and always on the last one. They keep their room
  and their place in the tab order (`Row quiet` in the kit).
- Only replies on the line shown are drawn, stopped and cleared. `placeOf` in `rows.ts` tells which line a reply is of,
  and `start` in `repliesPorts` (`src/ui-wiring.js`) which failed ones a new one clears.
- At a start, what is answered is the greeting shown: the message, once something was written under it, else the card's.
- Editing a greeting stores it as a message, beside the ones on the card.
- A note applies from the message it is written at. `NotesPort` can say how many other lines a change reaches and offer
  to make it on the shown line only; so far it does neither, and every change reaches all that follows.
- What is attached waits at the text box in this tab only, and is lost on a reload. A picture on another site is a link:
  drawing it would ask that site.
- An error shows on the message it concerns.
- A reply goes on when its tab closes. A tab opened later shows it.
- Not in this version: auto-swipe and its blacklist, the list and gallery switch, "expand message actions", settings
  for click-to-edit, delete confirmation and auto-saving edits, token probabilities, CFG, tool calls.

## What a tab holds

A point: a history and a message in it, in the tab's session on the server. Everything the page shows follows from it.
Swiping, sending and deleting move the point; the page never keeps one of its own. Each chat tab has its own session,
views and scroll position, so any number can be open, also on the same history.

## Reading

The page reads the views of the chats feature through `line.ts`, which adds the unfinished edits to what `messages.ts`
has. Components get rows from `model.ts` and never see a view. Changes made offline fit in there later without touching
what draws.

| View | Holds |
|---|---|
| `chats.messages` | the point, who is present, and the messages of its line in blocks |
| `chats.box` | the unsent text at the point |
| `chats.edits` | the unfinished edits of messages on the line |
| `replies.running` | the replies being written or failed, with their text |

- **Each message is sent once.** A message is an entity of its own, also when several lines or chats share it. Its token
  count, its links to lorebook entries and its speaker's name change without it, so they stand beside it.
- **Blocks** are lists of messages, about 32 long. The hash of a block stands for everything in it, so a device says
  what it has of a long chat in a few kilobytes, and is sent the rest. Whether a block ends at a message depends only on
  that message's id. Counted from the start of the line, one message put in or deleted would change every block after it;
  and blocks holding the text itself would send 32 messages again for one edit.
- **The newest messages are sent first,** then parts that double in size. After a lost connection the device says what it
  has got, and the parts go on from there.
- **The device keeps** what it got of a chat, by history and account, up to 64 million characters; the chats used longest
  ago go first. It shows a chat from there before the server answers. Once something was erased for good, a device drops
  all it keeps the next time it connects.
- **The server keeps** the stretches of the lines it read and what each read, and reads one again only after a change to
  that.
- **Typing doesn't reread the line.** The unsent text and the edits are views of their own.
- **Growing text.** A field that only got longer is sent as what was added. The server holds the length and hash of
  what it sent, not the text. On a slow connection several steps go as one.

## Actions

Registered in the command registry with `chat.` and `message.` ids, named by what they do. What the old page could do
already keeps its id, since the keys a user chose are stored by id. An action on a message acts
on the message focus is in, else the newest. It takes the chat tab it acts in from the tab in use. The buttons on a
message and at the text box are lists of command ids, held in one place, so choosing them can become a setting.

| Action | Does |
|---|---|
| `character.lastPoint` | goes to the last point with a character, or starts a chat if there is none |
| `character.newChat` | starts a new chat with a character |
| `chat.send` | sends the unsent text and asks for a reply; without text, asks for a reply |
| `chat.stop` | stops the replies in this chat |
| `chat.regenerate`, `chat.continue` | another reply in place of the last one; more of the last one |
| `chat.swipeLeft`, `chat.swipeRight` | moves between the versions at that place; past the last one of a reply, asks for another |
| `message.edit`, `message.acceptEdit` | starts and applies an edit |
| `message.leaveEdit`, `message.dropEdit` | closes an edit and keeps it unfinished; throws it away |
| `message.delete` | deletes a message, with Undo |
| `message.select` | selects or unselects a message |
| `message.versions` | lists every version of a message, the greetings among those of the first |
| `message.attach`, `chat.attach` | attaches files to a message; to the next one |
| `message.notes`, `chat.notes` | the notes that apply at a message; at the end of the line |
| `message.prompt`, `chat.prompt` | the prompt a reply was written with; the one the next would get |
| `chat.impersonate` | has the model write the user's next message into the text box |

## Drawing a message

A message is a row: who speaks, its text, its state (being written, failed, edited), its actions. The text is drawn by
`chat-text`, which gets everything it needs as arguments: the settings that shape text, the name styles, and the
message's voice (speaker, role, macro values). No global says which chat is shown, so any number of chats can be drawn
at once. A reply being written is drawn by the same component as a stored one, from `replies.running`. When the line
has the stored message, the row for the running one goes.

## New on the server

- `chats.messages` sends the whole line, newest messages first, and `chats.box` the unsent text.
- `replies.start` starts a reply over the connection: send, regenerate, swipe or continue, in one trip with the text
  sent. `replies.running` carries the text so far, and a failed reply with its error until it is dismissed or another
  is asked for there.
- `chats.edits` with actions to write, finish and drop an edit's draft.
- A window can have any number of chat tabs.
