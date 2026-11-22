# Looks

A **look** is how a name is drawn: one mechanism for every named thing (entries, worlds, characters, personas, tags,
groups, bookmarks), applied wherever its name is drawn. One editor, the **Look** screen, opens from any named thing.
The area is `@st/name-styles` (`packages/areas/name-styles`), its store side `src/name-styles-store.js`, the shapes `@st/protocol/name-styles`.

## What is stored

A thing is named by its `thing`: an entity id, or `bookmark-<id>` for a bookmark, which is a chat position and not an
entity. Each thing's look is a field of its own record (`\u0001nameStyle`; an entry's is `extensions.nameStyle` and travels with
world files and card books; a bookmark's is an entity of its own). A thing's other writes never touch its look.

```json
{
  "rest": [{ "property": "color", "value": "teal" }],
  "messageHover": [], "wordHover": [], "selected": [],
  "picture": { "before": true, "after": false, "crop": { "x": 0.25, "y": 0.1, "width": 0.5, "height": 0.33 } },
  "note": "the heir",
  "uses": ["8a4e7c1e-0f63-4d2b-9a8e-2b7c3d1f5e60"]
}
```

- Every part is optional; a level that leaves one out takes it from the levels under it. A layer is at most 32
  declarations, one per property. `note` is at most 80 characters. `uses` names at most 3 shared looks.
- A value of another shape is kept as written (a third party's `nameStyle` extension isn't ours to rewrite) and draws
  nothing.
- **Small picture**: the thing's own picture, a crop of it, or another image. Images and fonts are stored once by their
  bytes' hash and served with a cache that never asks again. Nothing removes one yet.
- **Shared looks** are `{ name, nameStyle }` under a random UUID, made in a world (travels with its export) or at the user's
  level (with the theme; every world; not exported). A thing names a shared look by id; resolution looks in the thing's
  world, then the user's, so moving one between the two rewrites nothing that uses it.
- **Tags**: a tag's formatting is its look. Upstream's `color` and `color2` are written into the look's rest layer as
  `background-color` and `color` on import, and a tag's definition carries no colors.
- **Fonts**: a world lists its uploaded fonts; an export carries their bytes. The app's own fonts are `noto-sans` and
  `noto-sans-mono`.

## The sanitizer

`sanitizeDeclaration` is the only way into a stored look. A declaration outside the limits is not stored, and the edit
answers each refused one with why. Values are printable ASCII with no `\`, `;`, `{`, `}`, `!`, `@`, `<`, `>`, backtick
or comment outside strings; strings only in `url()` and `font-family`; at most 2,048 characters. `url()` is allowed:
banning it is "arbitrary and bad" (owner, 2026-11-03).

Allowed, each with its own words and functions: colors (`color`, `background-color`, text fill, decoration and stroke
colors); `background-image` (gradients, `url()`), `background-clip` and the background's size, position and repeat;
`text-shadow`; `filter` (`drop-shadow`, `blur`); text stroke and `paint-order`; `text-decoration-line`;
`text-decoration-style` (`solid`, `double`, `wavy`: dotted and dashed belong to the trigger mark, so no name can pass
for one); the underline's thickness and offset; bounded `letter-spacing` and `word-spacing`; `font-weight`,
`font-style`, `font-variant-caps`; `font-family` (the app's font or one of the thing's world's); `opacity`; and
animations by the app's keyframe names only (`shimmer`, `breathe`, `flicker`, `drift`, `float`).

Everything else is refused: nothing that moves or sizes the span or reaches outside it (position, margins, display,
size, font size, line height, transform, `content`, z-index, custom properties, shorthands).

## Resolution

Per thing, most specific last (the look's default path, a setting): the **theme**; the thing's **world** (its shared
looks, then its own look), when it has one and isn't it; the **shared looks** the thing uses, in its order; the
**thing**. Per state layer each property comes from the last level that sets it.

**States** are separate layers: rest, **message pointed at**, **word pointed at or focused** (keyboard focus counts as
pointing), and **selected**. What is drawn is rest with the active states on top in that order. Each selector has the
specificity of one class, so custom CSS can restyle through classes.

A resolution reads only the things drawn, their worlds, the theme and the shared looks they name, bounded (64 distinct
shared looks per read).

## The trigger mark

The words that brought an entry into a reply are marked in the chat, on every message, from that reply's own
activation record, only where the stored text still holds them. The mark is a span of its own outside any name's span,
so no name's look can cover it. How it is drawn is the theme's: per state (rest, message pointed, word pointed), a
style (`dotted` by default, `dashed`, `large-dots`, `none`), a color and an opacity that fades only the line. "Only when
pointing at the message" is `none` at rest and `dotted` when the message is pointed at.

## Delivery and drawing

- Every view that draws names carries the resolved looks of exactly the things it draws, as a map of styles by content
  hash, so a world's entries with no look of their own share one style and two views' looks merge by key. A thing whose
  look was taken away is listed with no style, so a newer answer replaces the old rules.
- The page writes the held things' rules and font faces into one stylesheet, which is the only page-side copy of a
  look. The page resolves nothing.
- Areas never import each other: an area that draws names gets its looks through a port the server's wiring gives it
  from the looks area.
- One renderer draws every name of the app (`@st/page/name`). The element that counts as a name's message (a chat
  message, a list row, a card) carries `name-style-scope`. The picture and the note are drawn by the thing's rules, taking no
  room in the line. Motions move nothing around the name; names are drawn still where the device asks for reduced
  motion.
- **Names in the chat**: a message's stored text links the names of the entries of the chat's worlds (the worlds a
  reply in the chat reads). Links are never stored: every answer that carries messages carries theirs, keyed by the
  hash of the text looked through, newest first within the answer's read bound; the page asks for messages no answer
  looked through when they come into view. A commit that can change a name or the chat's worlds re-links the messages
  the tab holds and pushes them. A card's own book is not linked.
- Pointing at a name or a marked word shows the entry's card: its image, name, world, relations, the opening of its
  text, and what brought it into this reply. A click opens the entry.

## The Look screen

One live preview of the name, which responds to pointing, focus and selection; under it four small scenes, one per
state, all visible at once; clicking a scene picks the state being edited. The picture and the note are placed on the
preview itself. **Uses** lists the shared looks the thing uses, each marked "this world" or "everywhere", with **+
shared look**. One toolbar: each effect's button is a letter drawn with that effect; its controls carry **Applies to**
(theme, world, each shared look in use, just this thing, or a new shared look) and **Reset**. The last button shows the
state's CSS at this thing's level, the controls' declarations dimmed and the rest editable. An edit goes to the level
that supplies the value. Below, the name where it is drawn: a mention, a message's name line, a list, a card.

Effects: color or gradient; glow; outline; shadow; underline (solid, double, wavy); letters (spacing, weight, italic,
small capitals); typeface (the app's, or one uploaded into the world; a look never sets size); blur; motion, with a
still frame for reduced motion; picture beside it; note above it. Anything else stays as CSS on the screen.

Every edit is one request answering the Look screen's view and the looks of everything the tab draws; the user's other
tabs are pushed theirs.

## Open questions

- Marks of what the next reply will bring up ("also perhaps temporary 'will be brought up as of next message' too",
  owner, 2026-11-08), and of the unsent message: whether, and how without a request per keystroke.
- How a mark of a reply other than the latest is drawn on the Look screen (`earlierReply` state has no control).
- A picture of their own for entries, worlds and bookmarks.
- Removing a font from a world, and removing font or image files nothing lists.
- Names in a `<select>`'s options, a `title`, slash command suggestions, the saved-view picker's label and a group's
  name field are drawn plain.
- The font picker: mockup options first (owner).
