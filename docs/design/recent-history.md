# Recent history

Rejected for `engine/src/store/recent_history.rs`:

- Grouping entries by time gaps: it merges unrelated chats opened close together and splits one session at every pause.
- One entry per line end that has anything after it: 17 tries at one message, each with a reply, would be 17 entries.
