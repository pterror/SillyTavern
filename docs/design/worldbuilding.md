# Worldbuilding

- Screen mockups: https://claude.ai/artifact/SWFyMbRtYtRZv8yPQxCwST
- Target scale: 10 billion entries in a world, with no per-entry cost on any write or read; the page holds only what it
  shows. The read bounds in `packages/features/worldbuilding/protocol.ts` follow from this.
- An entry's worldbuilding data (`extensions.names`, `extensions.relations`, `extensions.nameStyle`) lives in
  `extensions` so it round-trips through upstream's card books.
- Relation kind names are the author's words, so the page never builds sentences from them: "in: The Lantern House",
  "owes → Ilse Varro".
- The page is built on interact's modules (`@pterror/interact-list`); a gap in interact is fixed in interact, never as a
  worldbuilding feature.
