# tags

The tag manager (`PAGE`, opened as a tab), the tags on a character, and finding or creating one. `server.ts` answers
through ports (`src/tag-ports.js`, over `src/library-engine-tags.js`).

- `VIEW` is the manager: the rows loaded so far, their order and counts. Rows load forward as the list scrolls. Tags
  created or renamed here stay at the top, marked "Kept at the top", while their own place isn't loaded.
- In your own order Alt+Arrow (Home, End) or a drag moves a tag. It shows at once; a move that fails after it was
  accepted is told by `failedMoves`.
- Every change shows at once and goes back if the server refuses it; the field shows why.
- `ON_VIEW` is the tags on one character, or those of a character that is being made: `AssignTags`, one
  `Picker multiple`. A search finds tags by name, and what is typed and not found becomes a new tag. Each chip shows
  whether that use is public (written into the card on export) or personal, and its menu switches it on that character.
- `FOUND_VIEW` is a search for one tag (`FindTag`), for bulk tagging and merging.
- Delete with merge (`DeleteTag`), and the questions and report of prune and restore (`Maintenance`), are kit `Dialog`s.
