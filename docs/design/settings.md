# Settings

How a setting's value is found is decided (the cascade). Which settings exist and where they are shown is not: the
settings redesign is a backlog item. The cascade is content over the version store (`state-model.md`).

## The cascade (decided)

A setting's value is the first statement found along a path of places, most specific first, else the setting's
default. How statements combine is part of the setting's schema: first wins (the default), merge field by field,
union of lists, a pure function, or every place's rules for the reading module to apply. Where a value comes from is
part of the answer, so the page can always say which place set it.

Default order, closest first:

1. **tab**: the tab's server session (`X-ST-Session`).
2. **chat**
3. **bookmarks**: the pinned bookmarks above this point in the chat, nearest first.
4. **character**: in a group, the speaking character, then the groups it is a member of (the relation "member of").
   A card's own statements are the character level.
5. **world**: the world the chat or entry belongs to. Where a setting's subject is an entry or a world, the relations
   the path names are followed within these levels.
6. **device**: one browser on one machine, for one user.
7. **user**

Then the default: the value when no level states one; it can't be moved or switched off. There is no level for guests
or drafts ("multiplayer guests: no such thing", "drafts: tf", owner, 2026-10-17).

- **No level is barred from any setting.** "what's per what: incorrect mental model" (owner, 2026-10-17). A theme can
  be stated per chat and per character, presets per device. A schema's order is only that setting's default order.
- **Every level keeps history the same way.** Statements at every level are changes in the version store, a tab's and
  a device's under nodes of their own, so all undo and branch alike. Latest never holds a setting.
- **A statement can be rules**: first-match conditions over where it is read (the card and its tags, the persona, the
  world, the device); if none holds, that place states nothing and the path goes on.

### The order is a setting

"the critical part" (owner). The order is the settings `order/<name>` (a list of levels, closest first) and
`on/<name>` (which are on), each statable at any level, for one setting or for every setting under a name prefix
(`order/generation/`, `order/`). "On this phone, my settings win over chats" is a device statement of the order; "never
let chats change my theme" is an `on/` statement at device or user level.

- A level switched off keeps its place: "ideally with the ability to toggle some off too i guess but preserve
  position" (owner). A toggle never edits the list, so switching a level on returns it to the same position.
- An id in a stated order that is not a level stays in the list and does nothing, so a level an extension adds later
  takes effect where it was placed. A level the list leaves out goes after the listed ones, in the shipped order.
- `order/` and `on/` resolve themselves: start from the shipped order, read them along it, read them again along the
  result, and repeat until the order stops changing. If an order repeats without being a fixed point, stop at the
  first repeat and use that order. The explanation shows the steps and names a cycle.

### Relations

No relation kind is special: "in" is only a name an example world uses. Which relation kinds a value is inherited
along is part of that value's path, data set per world or per setting; the app ships none, so a value applies to
exactly what it is set on until a world opts in. A path can follow several kinds in priority order, and a relation can
have several targets in its own order. Cycles stop at the repeat; an entry reached two ways counts once, at its first
position.

### The message tree

A statement at a message holds for everything under it, on that branch only. Settings stated on a bookmark are
inherited down the tree only from pinned bookmarks on the path (a following bookmark moves to each new message; a
pinned one stays); a following bookmark, or any position, resolves from the nearest pinned bookmarks above it. The
store keeps an index of the bookmarks matching a declared filter, not one per message.

## Tab and device

- A tab's statements stay with its session when a fresh tab takes it over, even on another device, as its chat
  position does. The tab shows what it states ("this tab: preset X") with a reset.
- A device is a random UUID in localStorage (`st:device`), shared by the users of that browser and sent with each
  request; no fingerprinting. Its record holds a name (suggested from the browser, editable), mobile or desktop as last
  seen, and when it was last seen; it is made when the user first states something at device level.
- An unknown UUID (storage cleared, a private window) loses nothing on the server. If the user has device records, a
  non-blocking prompt offers "use the settings of [device, last seen …] / new device / no".
- All tabs of a device share its statements live. User settings list the devices: rename, delete, restore.
- The level picker shows every level, "this tab" and "this device (name)" included. An edit goes to the level
  supplying the value.
- Import lands at user level; upstream's `chat_metadata.custom_background` becomes the chat's background statement;
  upstream's localStorage language becomes a device statement.
- Cost: a constant number of reads per resolved setting (one per place on its order, plus the order's own reads);
  nothing is per device, session or row.

## The level slider (owner)

Each panel has one level range slider ("level. slider.", owner, 2026-10-26). The panel shows the settings resolved
from the levels inside the range; the top handle is where edits go; each field carries a stripe in the color of the
level its value comes from, as theme variables, and the slider's positions are labelled so color is never the only
cue. The owner agreed to Okabe–Ito colors for default (none), preset (green), you (blue), character (orange) and chat
(purple).

## What's wrong with today's settings

Inventory of the four drawers (about 570 controls), as input to the redesign:

- **One idea, several places**: system prompt, after-history instructions, where card/persona/scenario/lore go, chat
  start and example separators, example messages, names in the prompt, stop strings, starting the reply, reasoning,
  streaming, one backend reachable through two API kinds, one sampler parameter under several names, and five
  mechanisms for picking templates automatically.
- **Grouped by API family, not by what it does**: Formatting is hidden under chat completion though its reply
  cleanup, stop strings, Start Reply With and Reasoning apply there; which sampler panel and prompt system shows is
  decided by the API kind, not by the backend the user picks.
- **Generation settings among display settings**: "Show {{char}}:" trims generated text; Prefer Char. Prompt,
  Example Messages Behavior, auto-swipe, auto-continue and others sit in User Settings.
- **Mechanisms shown as settings**: context size (a fact of the model), best-match tokenizer, the derive and bind
  options, bypass status check, relaxed API URLs.
- **Bundles holding the wrong things**: the theme holds behaviour toggles; a chat completion preset holds connection
  settings; a context template holds global switches.
- **Hidden or dead**: Advanced Mode hides about 40 settings ("vastly simplify options with advanced mode toggle
  (defaulting to off)", owner, 2026-09-11); several controls have no reader; appearance choices have no preview.

Decided: Lab Mode and Zen Sliders are dropped ("allow values out of range": fields accept any value; sliders cover the
usual range).

## Presets (decided)

"Preset" is not a level. A preset is a named set of statements; a statement at any level can include one, and the
preset's values apply at that level, under that level's own statements. So "this character uses preset X" and "this
device uses preset Y" work without a fixed slot in the order. An answer that says where a value came from names both
the level and the preset when the value came through one.

## Open questions

- Which levels the level slider covers, and the colors of the levels the owner's scheme doesn't name: its positions
  today are default · preset · you · character · chat, and the cascade has no preset level and has tab, bookmarks,
  world and device, which the slider doesn't.
