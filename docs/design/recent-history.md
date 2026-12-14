# Recent history

Recent history lets users find recent activity, in one chat or across all chats, without showing every swipe.

## Model

- An entry is a tip: the message where a line of the conversation ends, shown as that message (character or group,
  message, when). A message a tab is at is a tip; so is one a tab left, unless it went on below it.
- Tips that branch off the same split point are one group: the most recent shows as the entry, the others fold under it
  ("+16 other endings after message 9").
- Swipes of the last message with nothing after them are not tips; the swipe list shows them. A swipe,
  or a switch between replies of one message, leaves no tip. A message the user wrote is always a tip, even with no
  reply.
- There is no chat: a character's or group's tips are its tree's, from every tab; a tab that goes leaves its place a
  tip.
- The current position is the top entry. Entries are ordered by the latest activity under them.
- For one character or group, its tree's entries; for all, every tree's entries merged by time.

Rejected: grouping by time gaps (merges unrelated chats opened close together, splits one session at every pause); an
entry per line with anything after it (17 tries at one point that each got a reply would be 17 entries).

## Built

The store keeps it as each cursor move is recorded (`engine/src/store/recent_history.rs`): a move finds its split once, by the
depth jump pointers, and two indexes order the entries, a tree's and the account's (every tree's), so reading a page
is a scan of one of them and a constant number of reads per entry, whatever the depth. Deletes keep it consistent: a
deleted tip leaves its group. Reads are paged by cursor (`recentHistory`, `historyLeaves`).

The page (`packages/areas/recent-history`) reads the entries 50 at a time as the list is scrolled, and is pushed again
on every write while a tab shows it. It opens from the options menu ("Recent history") and the command palette
(`history.recent`).

## Choices made in building it, open to change

- A dialog in the app's popup style, rows in the chat list's style; the current place marked "Now".
- A row shows the start of its message, clamped to the chat list's three lines; the server sends 600 characters of it,
  cut at a word with an ellipsis, more than those lines hold across a wide layout. The chat shows the whole text.
- Two tabs, "This chat" and "All chats"; it opens on "This chat" when a chat is open. "This chat" lists the open
  character's or group's tree; "All chats" names each entry's character or group.
- A group shows its latest tip with "+N other endings after message M", or "from the start" when it splits off at
  the root, expanding latest first with "Show more".
- "When" is the message's own date; the order is by the latest move.
- No key binding. Choosing an entry closes the dialog. In a group chat it opens the chat where it is: going to a
  message of a group chat isn't supported by the app's navigation. Not virtualized.
