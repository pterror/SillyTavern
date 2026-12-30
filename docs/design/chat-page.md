# The chat page

How the first version of the new chat page works. The model is in [data.md](data.md), the connection in
[client-server.md](client-server.md), tabs in [tabs.md](tabs.md).

## Built so far

Chat tabs show the new page, `packages/features/chats/page`: `messages.ts` reads a chat from the device and the server,
`model.ts` holds what one tab shows and can do, `actions.ts` the actions and where they have controls, `Chat.tsx` and
`Message.tsx` draw. All of the server's side is there.

Not built: branches and moving between chats, export, and the rest of the old menu. The old chat is hidden but still
loaded: old code for replies, groups and extensions works on it.

## Settled with the user

- A chat isn't a thing of its own. There are points in a history; a chat is the line from a point back to the start.
  A tab holds a point. A character isn't a container of chats.
- Everything one can do is an action with a name and something it acts on. Buttons, keys, menus and the command palette
  refer to actions, and the user chooses which get which. This is part of a fully general UI and scripting, which isn't
  designed yet: nothing here may stand in its way, so no action lives in a button.
- Opening a character and going to the last point with them are two actions. "Open" is kept for the place a character
  (a moment, a lorebook, an entry, a tag) will have.
- Editing a message is editing any text. Cancel and Done stand at it from the start. Cancel or Escape puts the text back,
  with Undo, which goes on with the edit; Done, `$mod+Enter` or going on elsewhere in the page keeps it. Leaving the
  window, or using a menu or the formatting bar, isn't going on elsewhere. The character page and the list of greetings
  work the same way (`Edit` in `@st/kit`).
- Nothing moves as an edit of a message begins or ends, unless its source has other lines than its drawn text. The row
  under the message stays: Done and Cancel are where Edit was, then Save to New Branch, Copy and Delete, and the swipe
  controls keep their room. With Done and Cancel, the row has no more controls than while the message is read, or a
  row as wide as its controls would wrap as an edit begins; so a bookmark isn't set from it. The question which lines a
  change is for is asked in that row, after Save to New Branch.
- Save to New Branch (`$mod+shift+Enter` in the text) is done with an edit without changing the message: what was
  typed is a new message beside it, which the tab's line ends at, and the message keeps what followed it. Nothing is
  asked, whoever else has the message and whether it is a card's greeting, as nothing else changes. Undo goes back to
  where the line ended; the new message stays beside the old one, as a swipe of it.
- What is typed is kept on the server until then, so it survives a reload: a message with such a draft shows its editor,
  on other devices too, and nothing speaks of drafts. A plain edit is in place.
- Past the last version of a message of the user's, or of the line's first message that somebody says, Swipe right
  begins the next one, which the user writes in its place (`written.ts`): an empty editor as the speaker of the message
  it is beside, counted as one more than there are, and nothing under it. Only the page has it, and the tab's line
  stays where it is: Cancel, Swipe left, Done with nothing typed, or going on elsewhere with nothing typed is back at
  the line as it was, and a reload loses it. Done stores it beside the others (`messages.addSwipe`), where the line
  then ends, and asks for the reply to it, unless it is the first message. The same words as another version are that
  version, shown with its line, and nothing more is asked for. While it is open the line shown ends above it: nothing
  is sent from the text box, which says so, and what is changed "from here" is changed there. It has no Save to New
  Branch: there is nothing to branch from, and Done already puts it beside the others. A key held down goes through
  the versions and doesn't begin one. A first message that nobody says (a narrator's, a comment) has no such version.
- Any character can join or leave at any point; nothing is made for groups.
- An open chat loads whole, newest messages first, and is kept on the device.
- Several chats can be open in tabs. Selecting messages highlights the lorebook entries they brought up.
- No long press, and no bars that slide out as drawers. Timers, ids and token counts are always in the page, hidden
  with CSS.

## Our choices

Easy to change.

- **Temporary:** a click on a character goes to the last point with them, because the place a character opens to doesn't
  exist yet. Only the character list's default names that action; nothing else may rely on it.
- What a state changes shows at its message, in one way for all kinds (`Changes.tsx`): a line that opens in place. A
  change is stored as it is made and offers Undo; there is no Save. A kind says how it is worded and which controls it
  has, in `kinds.tsx`. What changes nothing (set again to what holds already) isn't shown, nor is a note without a text
  that isn't open.
- What the start holds doesn't show by itself. "What applies here" lists all that applies, leads to the state that says
  each, and can begin a change of it from the end of the line on. What is opened from there or added at the start shows
  above the first message while it is open.
- A key that no kind claims is never shown, neither at a message nor in that list.
- Who is there is such a kind, with an order and whether they are muted. Muted people reply only when chosen. If nobody
  can reply, the server says why (`whyNobody` in `src/rounds.js`).
- An action names the slash commands that run it (`commands`). What begins with any other command of the old chat
  (`commands.ts`) stays in the text box, with an offer to send it as written.
- The look settings are those that count in the tab: avatar shape and message style are the page tab's `data-avatars`
  and `data-messages`, whether names in messages have their looks its `data-name-looks`, and chat width its `--st-chat-width` (`packages/ui/src/appearance.ts`). For custom CSS, messages
  have the classes `mes` and `last_mes` and the attributes `is_user` and `ch_name`, and their parts `mes_text`,
  `mes_reasoning`, `name_text`, `mesAvatarWrapper`, `mes_lore` (the count of lorebook entries a reply used) and
  `lore-mark` (words that set entries off). The old classes `avatar` and `ch_name` have rules of their own
  elsewhere in the app, so they aren't used.
- Which words set off lorebook entries is recorded with each reply, as places in the messages above it. The server
  works out what that comes to for a line (`src/message-triggers.js`) and sends it beside the messages
  (`MessagesView.triggers`): of replies that had the same words, the last one counts, and words of a text changed since
  don't. A new reply is worked out and sent only for the blocks its words are in. Whether a reply is the last of the line
  is the page's to say (`lastReply` in `messages.ts`), so a new one wakes the messages of the one before it and no
  others.
- Words that set off one entry open it; those that set off several open the list of all that the reply used. A name
  within such words counts as the name.
- Deleting acts at once and offers Undo (`bin.undoMessages`), which restores from the recycle bin and puts a message
  taken out of the middle of a line back in its place.
- A change to a state that other lines go through is asked about at that state (`questions.ts`): how many other lines
  there are, and whether it is for all of them or only for this one. Every change to a state goes through
  `questions.change`. Until the user says, nothing is stored, and what they chose stays in view. An edit
  stays open, and its Cancel takes the question away. What is attached can't be for one line alone, as a message is told from its versions by what it says. A
  version off the line shown is deleted from every line that goes through it, asking if there is more than one.
- Deleting a character asks what goes along: the messages where nobody else ever was (chosen from the outset), those
  after some with others, those where others were there too, and lorebooks. The server names only the starts of those
  with others there, so they go with everything else from the same starts. If nothing was ever written with the
  character, it goes without a question. Undo brings all of it back, and the tab to where it was.
- A message's buttons show while it is pointed at, focused or tapped, and always on the last one. They keep their room
  and their place in the tab order (`Row quiet` in the kit).
- A bookmark is set and removed in the message's row: an outline where the message has none, filled where it has
  one, in one control that keeps its place and focus (`inPlaceOf` in `actions.ts`). Removing takes all that are at
  the message and offers Undo, which sets them again with their names. One that holds more than its name (settings
  stated at it, a name look) isn't removed there, and the message says why: those would go with it, and Undo
  couldn't bring them back.
- Only replies on the line shown are drawn, stopped and cleared. `placeOf` in `rows.ts` tells which line a reply is of,
  and `start` in `repliesPorts` (`src/ui-wiring.js`) which failed ones a new one clears.
- At a start, what is answered is the greeting shown: the message, once something was written under it, else the card's.
- Editing a greeting works like editing any message, and an edit that changes nothing stores nothing. While the first
  message still is the card's greeting (the one shown that nothing is written under, or a message stored from it that
  still says the same), Done asks in the row, as it asks about lines: "Change Character’s Greeting" or "Change Here
  Only". Nothing is stored until the user says, and Cancel takes the question away with the edit.
    - Only here: it changes in place and the card keeps its own. The changed one is stored as a message with
      `extra.greeting_edited`, which stands in the place of the card's among the versions at that start.
    - The character's: the card's greeting gets the text the way the character editor writes it
      (`writeGreeting`), so everything that shows it follows. Of a greeting nothing is written under, the history
      stores nothing. A message stored from it changes too, as any edit of it would, so the lines are asked about
      next if others go through it; it changes before the card, so nothing changes while that is unsaid. It offers
      Undo, which puts both back (`messages.greetingText`).
- What is attached waits with the unsent text, kept on the server under the same end: it survives a reload, shows in
  every tab and goes with the text. It goes when it is sent, or when the user deletes all of the text, which offers
  Undo.
- What is typed and sent is also kept in the browser until the server has it (`@st/page/unconfirmed`), so a lost
  connection and then a reload or crash lose nothing. The next page with that chat open passes it on: messages on their
  way are sent, each stored once however often it is sent, and the rest goes back into the box.
- A reply that couldn't be stored is shown like any other, with why, `Save it again` and `Discard`. Asking for another
  reply there first tries to store it, and isn't done if that fails.
- Nothing is fetched from another site until the user asks: a button stands in the place of each picture, video or sound,
  and one action shows all of them from a state on (`outsideMedia` held there). The old setting that allows media of
  other sites still allows it in texts.
- An error shows on the message it concerns.
- A request that reached for the model's server and gave no reply is kept with the message it was for, or that it was to
  stand in place of, or with the start: when, why, the service, the model, the status and what the server answered, never
  the key. It stays through other replies, reloads and restarts until the user deletes it. Each message shows one line,
  the last failure, as an error on the newest message and as a note on those before; `All 3` opens the rest. An answer is
  fetched when it is opened. What failed before anything was sent shows until it is dismissed.
- A reply the service ended early says so under it: `Cut off: hit the length limit`, else the service's own word
  (`Cut off: PROHIBITED_CONTENT`). It is kept with that swipe, and a continuation that ends well takes it away. Normal
  ends, tool calls and the user's own stop show nothing.
- A reply goes on when its tab closes. A tab opened later shows it.
- Not in this version: auto-swipe and its blacklist, the list and gallery switch, "expand message actions", settings
  for click-to-edit, delete confirmation and auto-saving edits, token probabilities (the server doesn't keep them), tool calls.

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
| `chats.box` | the unsent text at the point, and the files waiting with it |
| `chats.edits` | the unfinished edits of messages on the line |
| `chats.changes` | what the states of the line change, for the kinds the page shows |
| `replies.running` | the replies being written, with their text, and those that failed and aren't kept |
| `replies.failed` | the requests on the line that gave no reply, without what was answered |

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
| `states.begin` | goes to the start with one or several characters, and makes it if there is none |
| `character.delete` | deletes a character, with Undo |
| `chat.send` | sends the unsent text and asks for a reply; without text, asks for a reply |
| `chat.stop` | stops the replies in this line |
| `chat.regenerate`, `chat.continue` | another reply in place of the last one; more of the last one |
| `chat.swipeLeft`, `chat.swipeRight` | moves between the versions at that place; past the last one of a reply, asks for another, at any reply: the line then ends at the new one, and the old one keeps what follows it; past the last one of a message of the user's or of the first message, the user writes the next (above) |
| `message.edit`, `message.acceptEdit`, `message.dropEdit` | starts an edit; is done with it; cancels it |
| `chat.undo` | does what the Undo shown offers |
| `message.delete`, `message.deleteOne` | cuts one message out, with Undo; the first is its name at the end of the line, where nothing follows |
| `message.deleteFrom` | deletes a message and what follows it on the line, as one change, with Undo |
| `message.select` | selects or unselects a message |
| `message.bookmark`, `message.unbookmark` | sets a bookmark at a message that has none; removes those at it, with Undo |
| `message.versions` | lists every version of a message, the greetings among those of the first |
| `message.attach`, `chat.attach` | attaches files to a message; to the next one |
| `message.notes`, `chat.notes` | begins a note that applies from a message on; from the end of the line on |
| `message.join`, `chat.join` | adds somebody from a message on; from the end of the line on |
| `chat.leave`, `chat.mute`, `chat.unmute` | takes somebody away; keeps somebody from replying; ends that |
| `chat.earlier`, `chat.later` | moves somebody in the order of who replies |
| `message.lorebook`, `chat.lorebook` | uses a lorebook from there on |
| `message.set`, `chat.set` | sets a scenario, prompt texts or guidance from there on |
| `message.applying`, `chat.applying` | lists what applies at a message; at the end of the line |
| `chat.sendTo` | sends, and asks who replies |
| `chat.automatic`, `chat.notAutomatic` | has replies go on by themselves; ends that |
| `message.branch` | ends the tab's line at a message, so that what is sent next starts a branch there; what followed stays |
| `message.saveBranch` | is done with an edit by leaving the message as it is, with what follows it: what was typed is a new message beside it, which the tab's line ends at; Undo goes back to where the line ended |
| `message.character` | opens the editor of the character who wrote a message |
| `message.showOutside` | shows what other sites hold, from a message on |
| `message.prompt`, `chat.prompt` | the prompt a reply was written with; the one the next would get |
| `chat.impersonate` | has the model write the user's next message, which goes with what they typed, even once the page is gone |

## Drawing a message

A message is a row: who speaks, its text, its state (being written, failed, edited), its actions. The text is drawn by
`packages/features/texts`, as every text of the app is. It gets the settings and names of the tab the text is in, and
the message's voice (`TextVoice`: what a model wrote, what its names stand for). No global says which chat is shown, so
any number of chats can be drawn at once, and a text is drawn again only when something it uses changes. A reply being written is drawn by the same component as a stored one, from `replies.running`. When the line
has the stored message, the row for the running one goes.

## The list of messages

Every message of the line is in the document, in order and with everything in it, for as long as the tab lives, also
while another tab is shown. The browser lays them out: none stands at a height that was guessed, the browser's own
find reaches every message, and none changes size as it comes into view. It is the kit's `Feed` with `whole`
(`packages/kit/src/whole-feed.tsx`); without `whole` a feed draws only what is near the view, as the swipes do.

- **The newest messages are drawn first,** enough to fill the view, as the page opens. The rest are drawn above them a
  few at a time, about 8 ms of each frame, the nearest first, and the feed is `aria-busy` meanwhile. Older parts that
  come from the server later are drawn the same way.
- **Nothing in view moves as they come.** The browser's scroll anchoring keeps the view; where it doesn't act (at the
  very top, or in a browser without it) the feed takes back what the first message drawn moved by.
- **The view follows the end** while it is there, as a reply grows. Any scroll upwards leaves the end, and coming
  within 16 pixels of it going down is back at it.
- **A change costs what changed.** A new message is one more article; an edit, a swipe or a reply being written redraws
  its own row. The articles are siblings in groups of 32, since one put before others moves every sibling after it:
  an older message drawn moves its group and the groups after, not every message.
- **A control that depends on the whole page stays where it applies.** Asking for another version can't be done while
  a reply is written; its button at every reply is then disabled, not taken away, which would make it anew at each of
  them when the reply ends (`waits` in `actions.ts`). Only the buttons that can be seen follow it: the feed says of
  each article whether its controls can be (pointed at, focus within, or the last; `useSeen`), and a press asks again.
- **What every message has is listened for once.** An edit hears focus and presses from one watcher for the document
  (`edit.tsx`), not with listeners of its own there: a browser looks through all of a target's listeners to add or
  take away one, and runs every one of them at each event.
- **The controls of a message rest until it is in reach.** Each button is one of interact's widgets, with listeners
  at the window, sizes it watches and state of its own: five of them and a menu a message cost more than everything
  else in it, in memory, in the time to draw it, and for every event and frame after. The feed says which articles
  are in reach (the one under a mouse, and the last): the kit's `Button` and `MenuButton` draw the same elements
  elsewhere without the widget, and a press does the same, by pointer or key (`reach.ts`); a menu button becomes
  the widget as it is pressed. The two are different elements, so an article changes only while no press can be
  under way on it: a mouse is over it before it presses, a finger isn't, and neither is focus.
- **A closed menu holds no items.** `MenuButton` makes them once the button is under the pointer, holds focus or is
  open: each item costs as much as a button, and every message has a menu of 17.
- **A tab that isn't shown keeps its layout** (`public/css/tabs.css`). The tabs of a group lie over one another and
  only `visibility` tells them apart, so going back to one lays nothing out and it is scrolled where it was.

What still grows with the number of messages, measured in Firefox with 100, 1,000 and 10,000 messages of about 60
words (`MEASURED` in `whole-feed.tsx`; past it the feed warns in the console). A measurement must not look
through the document while the page works: at 10,000 messages one `querySelectorAll` a frame took more time than
the page did.

- Memory: about half a megabyte a message, 0.2, 0.6 and 4.6 GB. In the script's heap a message is some 300
  computations and 600 links between them, a thousand closures and 60 elements; four in ten of the computations
  are the three that each `Show` makes.
- The time until all are drawn: 0.8 s, 6 s and 67 s, in slices of 8 ms a frame: 6 to 7 ms a message at any
  length, about a quarter of it left idle between slices. The newest are on screen at once, and nothing in view
  moves while the others are drawn. Two parts still grow with the length: the layout after each slice, which
  moves every group below the one drawn into (0.4 ms a message at the start, 1 ms at 10,000), and the browser's
  collection of garbage, which goes through all that is kept.
- Showing or hiding the tab: 0.05, 0.15 and 1.2 s, nearly all of it the browser restyling every element for
  `visibility`, which is inherited. Whatever else hides a tab from the screen, from focus and from the search of
  the page is inherited too, or lays the tab out again.
- A reply that begins or ends changes the rows from its message on and the buttons that can be seen: no frame
  over 20 ms at 1,000, a few of 40 to 80 ms at 10,000.
- An edit that begins or ends: 0.03 s at any length. In Firefox the first press or focus after a tab of 10,000
  was drawn or shown again takes 0.1 s more, once, inside the browser.
- Closing the tab: 0.2 s at 1,000 and 1.9 s at 10,000, one frame, in which every message is disposed of and
  taken out. Loading the page again with 10,000 drawn, Firefox frees the old page in a pause of 20 s some time
  after.
- A change of the width, which lays every message out again.
- Anything that looks through the document (`querySelectorAll`, a list of elements by tag after some changes):
  40 ms a time at 10,000. Rules written into a style element, the same rules too, have every element styled
  anew: 1.4 s.

## New on the server

- `chats.messages` sends the whole line, newest messages first, and `chats.box` the unsent text.
- `replies.start` starts a reply over the connection: send, regenerate, swipe or continue, in one trip with the text
  sent. `replies.running` carries the text so far, and a reply that failed before anything was sent, with its error,
  until it is dismissed or another is asked for there. `replies.save` tries again to store one that couldn't be.
- `replies.failed` lists the requests that gave no reply, `replies.failedAnswer` reads what the server answered to one, and
  `replies.deleteFailed` deletes them.
- `chats.edits` with actions to write, finish and drop an edit's draft.
- A window can have any number of chat tabs.
