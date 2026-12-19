# Greeting ids

A character's greetings are an ordered list of `{ id, text }`; its default greeting is one id or none. An id is a whole
number, unique within the card, never reused for another of its greetings. Every reference to a greeting uses its id:
the default, the character info pager, an opening's link. No greeting position is stored, so adding, deleting or moving
greetings reindexes nothing.

A card has no two greetings with the same text (exact, whitespace included). An add or edit duplicating another
greeting's text is refused with that greeting's id; the page keeps the field open and unsaved and names the matching
greeting. The create form checks the same.

## Store

On the character entity: non-default greetings are the items of `alternate_greetings`, item number = id; the
default's text is `first_mes`, its id `first_mes_item` (absent for 0); the default's place among the others is
`extensions.greeting_default_position`; the next id is `greeting_next_item`. `greeting_written` (`{ id: ms }`) holds
when each greeting's text was written, set by the card write that writes the text: a greeting whose id keeps its text
keeps its time, so changing the default moves no time. Greetings written before the store kept times have none.

A change names each greeting it acts on by id plus the hash of the text it was read with; it is refused when that
greeting is gone or its text changed, and never applied to another greeting matched by text or position. An add names
only its position.

Answers carry only what changed: an edit answers the edited greeting and the revisions it applies between; add,
delete, move and default changes answer a compact delta; an opening edit answers only the affected groups. The page
applies a delta against its base revision, or rereads when stale. Token counts are a separate request.

Exact-text indexes find duplicate greetings and the openings matching a greeting's text, so an edit's cost doesn't
depend on unrelated conversations or greetings.

## Card file

Card files use upstream's format (`first_mes`, `alternate_greetings`, `extensions.greeting_default_position`), without
ids. Writing a card file into the store keeps the first copy of each text and assigns ids: a new character's greetings
get 0, 1, 2, … in order; over an existing character, a greeting whose text is already stored keeps its id, other
texts get new ids, and stored greetings missing from the file are deleted.

## Remembered greeting choice

A session at a tree's root remembers the card greeting it shows, by character and id or as the default. The choice
survives other greetings' adds, edits, moves and deletes; it ends when its greeting is deleted, the card's default
changes, or (in a group) its character leaves the group, and the tree then shows the default. A new chat shows the
default; a group's is that of its first member with greetings. The card counts default changes
(`greeting_default_epoch`); a choice holds while the count matches the one it was made under.

## Opening's card greeting

A stored opening names its source greeting in `extra.greeting_id`. The page names a not-yet-stored card greeting by id
and character, never by text or speaker name. An opening's greeting belongs to the character speaking it: a member's
in a group tree; otherwise the tree's own character's, including for the user's own first message in a character's
tree. A user's opening in a group tree has no greeting.

When a first message is written (stored, edited, imported or converted) with text exactly equal to a card greeting of
its character, it is linked to that greeting (`extra.greeting_hash`, the hash of its text then); otherwise it keeps its
source greeting, unlinked. A card greeting is omitted from the openings when its group's first stored opening is
linked to it with exactly its current text, kept as written (`ordered-lists.md`). Editing a greeting on the card offers
its new text beside an opening that keeps the old text.

## Character info pager

The pager holds each greeting with its id; every pager action names a greeting by character, id and text hash. The
character editor page's pager shows the greeting in the tab's view setting `char_info/greeting` (with its character),
so two tabs page independently and each keeps its place through a reload; the old character panel's pager shows the
character-level setting `greeting`, which the chat open answers with. A deleted greeting falls back to the card's
first. A tab's moves may arrive out of order: each carries its sequence among that tab's moves, and one older than the
tab's last stated move is dropped. Pager and chat keep separate positions; two actions copy one to the other, one
request each:

- **Use in chat** makes the shown greeting the open chat's opening, as swiping to it would; the previous opening keeps
  its replies. Disabled unless a chat with this character (or a group it belongs to) is open.
- **Show in character info**, in the opening's message menu, opens the character's editor page on its greetings, paged
  to the opening's linked greeting. Disabled when the opening has no live link.
