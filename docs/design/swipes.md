# The swipes of a message

One surface for any message's swipes: a chat message's, and a character's greetings, which are the swipes of its
chat's first message. It replaces the swipe picker (`public/scripts/swipe-picker.js`) and the
greetings popup. Area: `packages/areas/swipes`. How card greetings are identified is `greeting-ids.md`; their
order is `ordered-lists.md`.

## What it shows

A list of the target's swipes in the message's own order (so `#12 of 340` is the counter's 12/340), each
rendered as chat renders it, read-only, with an editor only for the greeting being edited. Each row: its number, whose
(for a chat message), when its text was written, its token count, its text; the current one marked. A card greeting,
and the opening that stands in for one, is dated by when the card set the greeting's text (`greeting-ids.md`), with
no date for a greeting written before the store kept that. An opening stored as an unchanged greeting is stored with
that time as its date, so it keeps it once the card's text changes.

Targets:
- a stored chat message's swipes (its siblings in the tree), in the tab's open chat;
- the open chat's first message: its stored openings, then the card greetings no stored opening already is;
- a character's card greetings, in card order (the greetings button in character info). When the open chat offers
  this card's greetings, each also says where it is among the chat's openings.

One component, the same controls on the same rows wherever it's opened: the card's operations (add, edit, reorder,
default, delete from the card) on every card greeting, each on its own card; delete from the chat on every stored
swipe; reorder on a message's swipes. A row is a card greeting when the server names it one (its id,
character and text hash), never by its text.

## Who holds what

The server keeps the tab's look (target, tokenizer, search, the list last read) and answers three views: the list, the
token counts by item id, and the search's matches by item id, so a search or a count never resends the texts. Views
carry versions; the newest wins whatever order they arrive in.

- **Counts** are made on the server, once per text, nearest the current one first, through the token count store, and
  pushed as they finish.
- **Search** uses the library and chat search's parser and the engine's tokenizer; matches come in steps with how many
  are checked of how many, and a newer search stops the old one. The page highlights the source tokens the server
  says matched.
- **Changes elsewhere** (a commit that adds, removes, edits or picks a message, or writes a card) push the tab's views.
- **Go** and chat deletes are the chat's own operations; this area doesn't reimplement them.
- **Greeting operations** name the greeting's character, id and text hash; a refusal says why, and the editor keeps
  what was typed.
- Nothing on the page counts tokens or matches text. Opening shows the dialog at once: the last view of the same
  target, else the dialog with its list loading.

## Rendering and finding your place

The rows around the current one are drawn first, then the rest in idle time; off-screen rows skip layout and paint.
The list is one list: no pages, no windowing. The list opens scrolled to the current swipe. A number typed
selects that row and scrolls to it; it doesn't send the chat anywhere: Go does, Enter in the number box, and
`/swipe-go`. Search hides what doesn't match without redrawing; clearing it scrolls back to the current one. Markers
beside the list show matches and the current one.

The swipe counter shows on every message, user messages included; with one swipe, other than on the last
message, it is dimmed. With more than one, a tap or click opens
the list.

## Adding a swipe

There are no chats as such: a character's greetings are ephemeral first messages. The page never holds
swipes the server doesn't have. A swipe added to a message is stored when it's added; at a first message shown
from the card, it is stored as an opening beside the card's greetings (a stored copy of the greeting would be a
duplicate once the card's greeting is edited). A temporary chat (no character or group) keeps its swipes on the page.
A new swipe goes last; an edit saved as a new swipe goes directly after the one it was made from.

## An edit with another swipe's text

An edit that becomes identical to an existing greeting or swipe goes to that one, with no duplicate, for every
message. A message's identity is everything it carries: its author, its exact text, whitespace included, the tool
calls it records, and the state changes it makes, in order. The author of a user
message is its persona by its avatar key, of any other its character by its id; names never count, so two personas or
two characters with one name are two authors. A lorebook a state change makes the chat read is that book, followed into
the book it was forwarded to, never its name: two links to one book are the same whatever name each was given, and a
rename changes no message. A card greeting is its character's text and makes no state changes. Two messages with one
identity are the same message, and two that differ in any of these are two messages.

No two messages under one parent are the same message. Every write that puts a message under a parent (a message sent
or generated, a new swipe, an added greeting, an import, an edit, a cut, a graft) goes through one placement step:
a new message that is one already there is that one, and a moved or edited message merges into the one already there,
as below. The store keeps an index of each parent's messages by identity, written in the commit of every write that
changes it (a message written, edited, moved or deleted, a book forwarded or deleted), so a placement looks up the
messages with the identity it places and compares only those: what it costs depends on the message, not on how many
alternatives are beside it. A store from before the index builds it when it opens.

The server decides, in the request that saves the edit, and the edit is all or none. When the edit makes it the same
message as another swipe, a finished edit merges the edited message into that swipe, so no duplicate is ever stored:
everything under the edited message moves under the swipe, each message among it merging the same way into the same
message already there; bookmarks keep their messages, and one on a merged message goes to the message it merged into;
the merged messages go: the state changes they make are the survivor's too, and any set on them later go with them. The
session shows the swipe, with the conversation it showed after the edited message. A card greeting that isn't stored is
stored as the opening that holds it (its greeting id, its exact text, so it is offered once) when there is something to
move under it; with nothing, the session just shows the card greeting and nothing is stored. The page shows the edit at
once, then what the answer says, with a notice naming the swipe. Every answer and push of a chat's openings carries the
store's revision taken before it was read, and the page takes none older than the openings it shows, so the page ends on
the server's latest openings whatever order they arrive in. A save while typing is refused with the swipe it matches and
the editor keeps its text unsaved, so typing through another swipe's text never moves the editor; so is Done while a
reply is being generated, until the reply is in.

## A group chat's first message

Its swipes are its stored openings and the
card greetings of every current member, in member order and each card in its order, each by its member. It is one
implementation with a character's chat, so everything above holds for it.

- A new group chat shows its first member's default greeting (the first member with greetings).
- A stored opening records its member as its speaker.
- Removed members' stored openings stay, after the members' greetings, and go back among them if the member returns.
  A session's choice of a removed member's greeting gives way to the default.
- Group chats stored before this kept their members' openings as a chain with no speaker; they are not rewritten. The
  chain's root is an opening from no greeting, and the rest stay as messages under it.

## Open questions

- Whether a long list streams (its rows around the current one first, then the whole list).
- Whether the page keeps the last whole list of each target in IndexedDB, shown on open until the server's arrives.
- How matches are marked (the code uses `<mark class="match">` colored by `--match-color`).
