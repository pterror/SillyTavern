# Greeting ids

A character's greetings are an ordered list of `{ id, text }`, and its default greeting is one id or none. An id is a
whole number unique within the card and never given to another greeting of it. Everything that refers to a greeting
refers to its id: the default, the greeting character info shows, an opening's link. Nothing stores a greeting's
position, so nothing is reindexed when greetings are added, deleted or moved.

No two greetings of a card have the same text (exact text, whitespace included). An add or edit to another greeting's
text is refused with that greeting's id, and the page keeps the field open, unsaved, saying which greeting it is the
same as. The create form checks the same.

## In the store

On the character's entity: the non-default greetings are the items of `alternate_greetings`, an item's number being
its id; the default's text is `first_mes` and its id `first_mes_item` (absent for 0); where the default sits among the
others is `extensions.greeting_default_position`; the next id is `greeting_next_item`. When each greeting's text was
written is `greeting_written` (`{ id: ms }`), set by the card write that writes the text: a greeting whose id keeps its
text keeps its time, so making another greeting the default moves no time. A greeting written before the store kept
times has none.

A change names each greeting it acts on by its id and the hash of the text it was read with, and is refused when that
greeting is gone or its text is no longer the one read, never applied to another greeting found by text or position.
An add names only where it goes.

Answers carry only what changed: an edit answers the edited greeting and the revisions it applies between; add,
delete, move and default changes answer a compact delta; an opening's edit answers only the affected groups. The page
applies a delta against its base revision, or reads again when stale. Token counts are asked for separately.

Exact-text indexes find duplicate greetings and the openings matching a greeting's text, so an edit's work doesn't
depend on unrelated conversations or greetings.

## In the card file

Cards are upstream's format (`first_mes`, `alternate_greetings`, `extensions.greeting_default_position`), with no ids.
A card file written into the store keeps the first copy of each text and gets its ids there: a new character's
greetings get 0, 1, 2, … in order; over an existing character, each greeting whose text it already has keeps that id,
any other text gets a new id, and a stored greeting the file lacks is gone.

## Remembered choices

A session at a tree's root remembers the card greeting it shows by its character and id, or as the default. A choice
holds through other greetings' adds, edits, moves and deletes, and ends when its greeting is deleted, its card's
default changes, or (a group's) its character is no longer a member; the tree then shows the default. A new chat shows
the default; a group's is its first member's with greetings. The card counts its default changes
(`greeting_default_epoch`), and a choice holds while the count is the one it was made under.

## An opening's card greeting

A stored opening names the greeting it came from in `extra.greeting_id`. The page names a card greeting not stored yet
by that id and its character, never by its text or its speaker's name. An opening's greeting is of the character it is
spoken by: a member's in a group's tree; the tree's own character's otherwise, including for a user's own first
message in a character's tree. A user's opening in a group's tree is no greeting's.

When a first message is written (stored, edited, imported or converted) and its text is exactly a card greeting of its
character, it is linked to that greeting (`extra.greeting_hash`, the hash of the text it had); any other keeps the
greeting it came from, unlinked. A card greeting is left out of the openings when its group's first stored opening is
linked to it with exactly its current text, kept as it is written (`ordered-lists.md`). Editing a greeting on the card offers its
new text beside an opening that keeps the old text.

## The greeting character info shows

The pager holds each greeting with its id, and every pager action names a greeting by its character, id and text hash.
The character editor page's pager shows the greeting of the tab's view setting `char_info/greeting` (with the
character it is of), so two tabs page apart and each keeps its place through a reload; the old character panel's pager
shows the setting `greeting` stated at the character's level, which the chat's open answers with. A deleted greeting
gives way to the card's first. A tab's moves may arrive out of order: each carries its place among that tab's, and one
older than the tab's last stated is not kept. The pager and the chat keep separate positions, and two actions copy one
to the other, each one request:

- **Use in chat** makes the shown greeting the open chat's opening, as swiping to it would; the opening the chat had
  keeps its replies. Disabled unless a chat with this character (or a group it is a member of) is open.
- **Show in character info**, in the opening's message menu, opens the character's editor page on its greetings,
  paged to the greeting the opening is linked to. Disabled when the opening has no live link.
