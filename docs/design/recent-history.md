# Recent history

Model agreed with the owner (2026-11-02); built (2026-11-16). The owner's ask: "is there a way to check recent history
(of a chat/all chats)? the idea is for users to find recent stuff without showing every little swipe".

## Model

- An entry is a tip: the message where a line of the conversation ends, shown as that message (character or group,
  message, when). A message a tab is at is a tip; so is one a tab left, unless it went on below it.
- Tips that branch off the same split point are one group: the most recent shows as the entry, the others fold under it
  ("+16 other tries from message 9").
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
deleted tip leaves its group. Reads are paged by cursor (`recentHistory`, `historyLeaves`). The indexes are derived data: a
store built by another version, or not at all, builds them when it is opened, in bounded resumable steps
(`recent_history::build_step`).

The page (`packages/areas/recent-history`) reads the entries 50 at a time as the list is scrolled, and is pushed again
on every write while a tab shows it. It opens from the options menu ("Recent history") and the command palette
(`history.recent`).

## Choices made in building it, for the owner to keep or change

- A dialog in the app's popup style, rows in the chat list's style; the current place marked "Now".
- Two tabs, "This chat" and "All chats"; it opens on "This chat" when a chat is open. "This chat" lists the open
  character's or group's tree; "All chats" names each entry's character or group.
- A group shows its latest tip with "+N other tries from message M", expanding latest first with "Show more".
- "When" is the message's own date; the order is by the latest move.
- No key binding. Choosing an entry closes the dialog. In a group chat it opens the chat where it is: going to a
  message of a group chat isn't supported by the app's navigation. Not virtualized.
