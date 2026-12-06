# Ordered lists

How a message's swipes, a tree's openings, and the sources of a world relation keep an order of their own
(`engine/src/store/order.rs`). Fractional positions are not used. A position placed again and again at one spot grows without bound, and renumbering neighbors is write
amplification.

## The structure: a counted skip list

The order has to answer **rank** (where a node is) and **select** (the node at a rank) while nodes are inserted
anywhere; no structure does both with a constant number of writes per insert (Fredman and Saks, 1989). Each list is a
skip list in the keyspace, with counts:

- A node's height is fixed at creation from its id alone, `1 + ⌊tz(splitmix64(x)) / 2⌋` capped at 32, so nothing is
  ever rebalanced or renumbered, replay derives the same heights, and since the store assigns ids nobody can line
  inserts up with heights.
- Each level has a link to the previous and next node and a span (how many places ahead the next one is). Keys are
  fixed width: `LIST_LINK (list, x, i)`, `LIST_HEAD (list, i)`, `LIST_TAIL (list, i)`, `LIST_COUNT (list)`.

| Operation | Reads | Writes |
|---|---|---|
| insert at the end | O(1) | O(1) |
| insert after a node | O(log n) | O(log n) |
| remove; move (remove plus insert) | O(log n) | O(log n) |
| rank, select | O(log n) | — |
| a page of `L` from a node or a rank | O(log n + L) | — |
| count, first, next, previous | O(1) | — |

Costs are expected. A commit's derivers run one after another per tree, so an insert's reads always see the list as it
is.

## Chat messages

- Every message is in one list: its parent's replies, or one greeting group of its tree's openings. There is one order
  and no second index beside it. A reply count is `LIST_COUNT`. With no choice made, a fork follows its list's last
  reply.
- Where a message goes is a record of its own, `messagePlace (message, after | first | from, group)`. Order is an
  operation in the log like every other change:
  - a generated reply, or a swipe added, goes last;
  - **a version** (save as new swipe, an edit of a card greeting) is made from another version, its origin; versions
    are oldest first. A new version goes after its origin and after every version already made from it, or from those
    (`messagePlace`'s `from`, which also records the origin: `VERSION_OF (message)`, `VERSIONS (origin, message)`).
    Placing one reads O(log n) for each version made from its origin. A deleted version's versions become its
    origin's;
  - **the current version comes last**: a version that shows its source's current text, the card greeting or the
    opening that stands in for it, is last among the versions made from that source. A version made from it goes
    directly before it, so each edit of the current version lands next to it;
  - **a move** among swipes (the list's drag) is a place;
  - **a graft** goes directly after the message it is put above, which then moves under it;
  - **a cut** puts what it moves up where the cut message was.
- An edit changes no order. Upstream imports append in their array order.
- The swipe list opens at the current one's place, and a typed number is a select; none of these reads the
  whole list.
- Stores from before this format are converted once by `scripts/convert-message-order.mjs` with the server stopped; a
  store without the mark is refused at start.

## Openings and card greetings

A tree's openings are in card order (a group's: its members in order, each card in its order): for each card
greeting, the openings stored from it, oldest first, then the greeting itself, the current version; then the openings
from no greeting; then those from deleted greetings and former members.

- One list per greeting group, `List::roots(tree, group)`: group 0 for none; for a greeting, its id + 1 for the tree's
  own character, or the character's entity id × 2³² + its id + 1 for a group member's. `LIST_GROUPS (tree, group)`
  lists the groups a tree has openings in.
- The opening holding a greeting is last in its group, linked to it (`extra.greeting_id`) with exactly its text, and is
  shown in the greeting's place. Which opening holds each group's greeting is kept as it is written
  (`STANDIN (tree, group)`), when an opening is placed, moved, deleted or edited and when the card's greeting is
  edited, so no read decodes an opening or compares a text.
- No opening but the one holding the greeting goes after it: `messagePlace` puts one placed last, or after it,
  directly before it. Where a new opening goes: one from a greeting last in its group, so right before the one holding
  the greeting; one from no greeting last in group 0; a version made from a stored opening by the rule for versions
  above. An in-chat edit of a card greeting is a version of it: it is stored
  right before the greeting, which is offered again after it.
- An edit moves an opening only when it changes the opening's group, or makes it hold its greeting (it then goes last).
  An edit of its text otherwise keeps its node and place; the opening that stops holding its greeting stays where it
  is, and the greeting is offered after it. A change of the card's greeting moves nothing either: the old copy is then
  the newest of the stored versions, before the card's new text.
- Stores whose groups were ordered by the earlier rule (the holder first, then newest first) are converted once at
  open, before requests (`openingOrderStep`, marked done by `ORDER_CURSOR`): each group's openings by when they were
  made, oldest first, the one holding the greeting last. What a version was made from wasn't stored then, so a copy of
  a copy isn't kept beside its origin, and drags within a greeting group aren't kept. Reply lists keep their order.
- An opening's number, the opening at a number, and the count are read from two counted radix trees per tree
  (`engine/src/store/openings.rs`) and the card's counted item index (below): the openings of its card's items by
  `(card, item position, message)`, those holding their greeting marked; and every opening of a greeting group by
  `(group, message)`, marked while the greeting is on its card, for the groups after group 0. Each answer reads O(log n)
  nodes for each member card, never the card's greetings or the tree's groups. The default greeting, which sits among
  the items by `ext:greeting_default_position`, is counted apart: one list count and one read of its holder.
- A card change reaches the trees with openings of that greeting (`GREETING_TREES (card, greeting, tree)`): an edit
  rereads each one's holder, O(1) per tree; a move, removal, or change of default moves or unmarks each of that
  greeting's openings, O(log n) per opening.
- Stores from before these structures fill them while they serve (`openingIndexStep`, run from open without holding
  it up): a step is one job of the commit pipeline, so writes and reads go between steps, and rebuilds whole trees from
  their lists by the same rule, in O(n log n) for the n it reads. Writes keep only the trees the fill has passed; a read
  of a tree, or of a member card's items, it hasn't reached builds them for itself, at the cost of building them.

## Item lists

Each entity's item lists (`ITEM (entity, list, position)`) have a counted index beside them
(`engine/src/store/item_order.rs`), a counted radix tree by `(position, item)` with the items whose value is a non-empty
text marked: an item's rank, the item at a rank, and a list's count, in O(log n). Item places, item deletes and item
value writes keep it current; stores from before it fill it while they serve, one entity at a time, by the same steps.

## World relations

The sources of kind `k` that target `t` in book `b` form one list, `(b, k, t)`; an entry is in as many lists as it has
relations, so a node is `(list, e)`, its height from `mix(list, e)`. Placing a relation names the source it goes
after. An export writes each list's order as its array order. The code still keeps a fractional `position` per
relation and a counted radix tree over it; this list replaces both.

## Unverified

- A page is `L` point gets instead of one range scan. Not measured.
- A move between two lists is one record derived in one commit, so a commit that can't apply writes nothing.

## Open questions

- Whether a world's own order (which the author reorders) becomes one more list per book. This doc said so; the
  worldbuilding store keeps it as a counted radix tree by `displayIndex`, which also holds the counts the top of a cell
  is read from.
