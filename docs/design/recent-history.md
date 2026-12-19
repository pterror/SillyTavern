# Recent history

Recent history finds recent activity, in one chat or across all chats, without listing every swipe.

## Model

- An entry is a tip: the message where a line of the conversation ends, shown as that message (character or group,
  message, time). The message a tab is at is a tip; so is a message a tab left, unless the tab continued below it.
- Tips branching off the same split point form one group: the most recent is the entry, the others fold under it
  ("+16 other endings after message 9").
- Swipes of the last message with nothing after them are not tips; the swipe list shows them. A swipe, or a switch
  between replies of one message, leaves no tip. A user-written message is always a tip, even without a reply.
- There is no chat entity: a character's or group's tips are its tree's, from every tab; a closing tab leaves its
  place as a tip.
- The current position is the top entry. Entries are ordered by their latest activity.
- One character or group lists its tree's entries; "all" merges every tree's entries by time.

Rejected: grouping by time gaps (merges unrelated chats opened close together, splits one session at every pause); an
entry per line with anything after it (17 tries at one point, each with a reply, would be 17 entries).

## Implementation

The store updates it on each recorded cursor move (`engine/src/store/recent_history.rs`): a move finds its split once,
via the depth jump pointers, and two indexes order the entries, per tree and per account (all trees). Reading a page
scans one index with a constant number of reads per entry, at any depth. Deletes keep it consistent: a deleted tip
leaves its group. Reads are cursor-paged (`recentHistory`, `historyLeaves`).

The page (`packages/areas/recent-history`) reads 50 entries at a time on scroll and is pushed again on every write
while a tab shows it. It opens from the options menu ("Recent history") and the command palette (`history.recent`).

## Implementation choices, open to change

- A dialog in the app's popup style, rows in the chat list's style; the current place marked "Now".
- A row shows the start of its message, clamped to three lines like the chat list; the server sends 600 characters,
  cut at a word with an ellipsis, more than three lines hold in a wide layout. The chat shows the whole text.
- Two tabs, "This chat" and "All chats"; opens on "This chat" when a chat is open. "This chat" lists the open
  character's or group's tree; "All chats" names each entry's character or group.
- A group shows its latest tip with "+N other endings after message M", or "from the start" when it splits at the
  root; it expands latest first with "Show more".
- The shown time is the message's own date; the order is by latest move.
- No key binding. Choosing an entry closes the dialog. In a group chat it opens the chat at its current place: the app's
  navigation can't go to a message of a group chat. Not virtualized.
