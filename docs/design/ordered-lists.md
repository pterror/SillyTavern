# Ordered lists

Reasons behind `engine/src/store/order.rs`:

- No fractional positions: a position inserted again and again at one spot grows without bound, and renumbering
  neighbors instead is write amplification.
- O(log n) per insert, not O(1): no structure answers both rank and select with a constant number of writes per insert
  anywhere (Fredman and Saks, 1989).
- `height` is a function of the node's id, and the store assigns ids, so no client can line up its inserts with node
  heights.
- Relations of one kind to one target are such a list per lorebook. One whose source or target is deleted or in the
  recycle bin keeps its node but isn't counted: reads step over it, and it is where it was when it comes back.
- Not measured: a page of `L` nodes costs `L` point gets, not one range scan.
