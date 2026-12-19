# Swipe list

One surface for any message's swipes: a chat message's, and a character's greetings (the swipes of its chat's first
message). Replaces the swipe picker (`public/scripts/swipe-picker.js`) and the greetings popup. Area:
`packages/areas/swipes`. Card greeting ids: `greeting-ids.md`; their order: `ordered-lists.md`.

## Contents

The target's swipes in the message's own order (`#12 of 340` matches the counter's 12/340), each rendered as the chat
renders it, read-only, with an editor only on the greeting being edited. Row: number, speaker (chat messages), when
its text was written, token count, text; the current swipe marked. A card greeting, and the opening standing in for
one, is dated by when the card set the greeting's text (`greeting-ids.md`); greetings written before the store kept
times have no date. An opening stored as an unchanged greeting stores that time as its date, so it keeps it after the
card's text changes.

Targets:
- a stored chat message's swipes (its siblings in the tree), in the tab's open chat;
- the open chat's first message: its stored openings, then the card greetings no stored opening already is;
- a character's card greetings, in card order (the greetings button in character info). When the open chat offers
  this card's greetings, each also shows its place among the chat's openings.

One component, same controls on the same rows wherever opened: card operations (add, edit, reorder, set default,
delete from card) on every card greeting, each on its own card; delete from chat on every stored swipe; reorder on a
message's swipes. A row is a card greeting only when the server says so (its id, character and text hash), never by
its text.

## Server and page

The server keeps the tab's view state (target, tokenizer, search, last list read) and answers three views: the list,
token counts by item id, and search matches by item id, so a search or count never resends the texts. Views carry
versions; the newest wins regardless of arrival order.

- **Counts**: computed on the server, once per text, nearest the current swipe first, through the token count store;
  pushed as each finishes.
- **Search**: uses the library and chat search parser and the engine's tokenizer; matches arrive in steps with
  checked/total progress, and a newer search cancels the old one. The page highlights the source tokens the server
  reports as matched.
- **Changes elsewhere** (a commit that adds, removes, edits or picks a message, or writes a card) push the tab's views.
- **Go** and chat deletes are the chat's own operations; this area doesn't reimplement them.
- **Greeting operations** name the greeting's character, id and text hash; a refusal says why, and the editor keeps
  the typed text.
- The page never counts tokens or matches text. Opening shows the dialog immediately: the last view of the same
  target, else the dialog with its list loading.

## Rendering and navigation

Rows around the current swipe render first, the rest in idle time; off-screen rows skip layout and paint. One list:
no pages, no windowing. It opens scrolled to the current swipe. A typed number selects that row and scrolls to it
without moving the chat; Go, Enter in the number box, and `/swipe-go` move the chat. Search hides non-matches without
redrawing; clearing it scrolls back to the current swipe. Markers beside the list show matches and the current swipe.

Every message shows the swipe counter, user messages included; with one swipe it is dimmed, except on the last
message. With more than one swipe, a tap or click opens the list.

## Adding a swipe

There are no chat entities: a character's greetings are ephemeral first messages. The page never holds swipes the
server lacks. A swipe added to a message is stored on add; at a first message shown from the card it is stored as an
opening beside the card's greetings (a stored copy of the greeting would become a duplicate once the card's greeting
is edited). A temporary chat (no character or group) keeps its swipes on the page. A new swipe goes last; an edit
saved as a new swipe goes directly after its source.

## Edits that match another swipe

An edit that becomes identical to an existing greeting or swipe resolves to that one, with no duplicate, on every
message. Message identity is everything it carries: author, exact text (whitespace included), recorded tool calls,
and its state changes in order. A user message's author is its persona by avatar key; any other message's is its
character by id. Names never count: two personas or two characters with one name are two authors. A lorebook a state
change makes the chat read is identified by the book itself, following forwards to the target book, never its name:
two links to one book are equal whatever each is named, and a rename changes no message. A card greeting is its
character's text with no state changes. Equal identity means the same message; any difference means two messages.

No two messages under one parent have the same identity. Every write that puts a message under a parent (send,
generate, new swipe, added greeting, import, edit, cut, graft) goes through one placement step: a new message equal to
an existing one is that one, and a moved or edited message merges into the existing one, as below. The store keeps a
per-parent index of messages by identity, written in the commit of every write that changes it (message written,
edited, moved or deleted; book forwarded or deleted), so placement looks up only the messages with the identity it
places: cost depends on the message, not on how many siblings it has.

The server decides in the request that saves the edit; the edit is all or nothing. When the edit makes the message
equal to another swipe, a finished edit merges the edited message into that swipe, so no duplicate is ever stored:
everything under the edited message moves under the swipe, each descendant merging the same way into an equal
existing message; bookmarks keep their messages, and a bookmark on a merged message moves to the message it merged
into; merged messages are deleted: their state changes are the survivor's too, and any set on them later go with them.
The session shows the swipe, with the conversation it showed after the edited message. An unstored card greeting is
stored as its holding opening (its greeting id, its exact text, so it is offered once) when there is something to move
under it; otherwise the session just shows the card greeting and nothing is stored. The page shows the edit
immediately, then the answer's result, with a notice naming the swipe. Every answer and push of a chat's openings
carries the store revision taken before the read, and the page drops any older than the openings it shows, so it ends
on the server's latest openings regardless of arrival order. A save while typing that matches another swipe is refused
with that swipe, and the editor keeps its text unsaved, so typing through another swipe's text never moves the editor;
Done is refused the same way while a reply is generating, until the reply is in.

## Group chat first message

Its swipes are its stored openings and every current member's card greetings, in member order, each card in its own
order, each attributed to its member. Same implementation as a character's chat; everything above applies.

- A new group chat shows the default greeting of its first member with greetings.
- A stored opening records its member as speaker.
- Removed members' stored openings stay, after the members' greetings, and return among them if the member rejoins.
  A session's choice of a removed member's greeting falls back to the default.
- Group chats stored before this kept members' openings as a speakerless chain; they are not rewritten. The chain's
  root is an opening from no greeting, and the rest stay as messages under it.

## Open questions

- Whether a long list streams (rows around the current swipe first, then the whole list).
- Whether the page caches each target's last whole list in IndexedDB, shown on open until the server's arrives.
- How matches are marked (the code uses `<mark class="match">` colored by `--match-color`).
