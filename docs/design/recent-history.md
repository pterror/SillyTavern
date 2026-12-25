# Recent history

Rejected for `engine/src/store/recent_history.rs`:

- Grouping entries by time gaps: it merges unrelated lines opened close together and splits one session at every pause.
- One entry per end: 17 tries at one message would be 17 entries. They split off at one state, so they are one group.
- Listing only where tabs have been: the lists then depend on how one got somewhere, and disagree with each other.
