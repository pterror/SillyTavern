# Characters, histories and lorebooks

What the app stores and how the parts belong together. The prompt built from it is in `prompt-model.md`, the worldbuilding
page in `worldbuilding.md`, and how pages get at it in `client-server.md`.

Lines marked (user) are the user's decisions. The rest follows from them or was chosen to fit them, and can change.

## Aims

- Personas are characters. Groups aren't a thing of their own. (user)
- Any character can join or leave at any point. (user)
- History is states and links between them. No history belongs to a character. (user) There are no chats: "the issue is the
  'chat' which *we don't have*". (user)
- Inventories, pregnancies, stats and the like must be possible without the app special-casing any of them. (user) So
  anything can have facts, points in the history hold them, and the app never knows what they mean.
- Nothing loads a whole thing where a part is needed. (user) No operation returns "the character" or "all settings": a
  read names the fields it wants, for as many things as it wants.

## Histories

A **state** is a moment: what was said there, and what it holds. It says which state it follows; several may follow the same
one, and those are alternatives. A state that follows none is a **start**: it has no text, and holds who is there before
anything is said. A **line** is a state and all those above it, up to the start. An **end** is a state that nothing follows.
A history is a start with everything that follows it. That is only how states are stored and named, and nothing applies to
"a history": everything ever begun with the same people is in one.

- **The start isn't special.** Whatever a state can have, any state can have.
- **The greetings** are the alternatives right after a start: those of everyone present, used or not. Lines that begin with
  the same greeting part ways after it.
- **Two starts are the same state** only if everything they hold is the same, their name included. Beginning with some people
  goes to the start that holds exactly them, and makes it if there is none. So a start with a note or a name is another one
  than the plain one, and one gets there from the lists or from a line that began there. Starts of the user's old groups
  aren't merged.
- **A start that nothing follows** is erased when one leaves it, unless a tab is there or it holds more than people or unsent
  text.

### What a state holds

What a state holds applies from there on, to everything that follows it, until a later state changes it. Each item has a key
of its own, so changing one leaves the others alone. A name, a picture, tags and the favorite mark belong to the one state
they are given to and apply to nothing that follows.

| Item | Holds |
|---|---|
| a person present | the character, their place in the order, whether they are muted |
| a note | text, place in the prompt, role, condition |
| a lorebook in use | the lorebook |
| settings | the values stated there |
| a fact | about anything, by its id; any name, any value |

- **Muted** is present without replying unasked. Their greetings are offered.
- **The user** is present through their messages, each of which names the character they played. Whom they play next is a
  setting, as today, so starts don't split by it, and two tabs at the same point can differ. It counts for what is written
  next in that tab. A reply counts as answering whoever the last user message above it names, whichever tab asks for it;
  only where there is none yet does the tab's setting decide.
- How replies are chosen, whose definitions are sent, and how long until the next automatic reply are ordinary settings.

### Changing a state

A change applies to what one says it applies to, never silently to more. The user on what a change applies to: "ask and/or
offer tools to change the selection to them (probably not or)"; on inserting, cutting and deleting messages: "all either
branch or inplace". (user) So each change says which:

- **In place:** the state itself changes, for every line that goes through it.
- **Beside it:** a new state with the change stands beside the old one, and only the line one is on goes through it. What
  follows moves along; what other lines go through too is copied. Beside a start, that is another start. The line's own old
  states then go to the bin.

An edit of a message can also be kept as a branch: a new state with the text stands beside the old one, and the line one
is on ends at it. The old state keeps what follows it, and no line changes but one's own, so nothing is asked.

The answer to a change says how many other lines go through the state, so that a page can ask first. It is the same for text,
people, notes and settings, and at the start as anywhere. Beginning somewhere else, by choosing other people at a start that
nothing follows, is no change but going to another start.

### Finding states

- What is listed for a character is the ends the character is or was in, latest first. Ends that split off at the same state
  are one group, which shows its latest. Bookmarks mark the ends they are at. The list of everything and the list within a
  line are the same list with another limit. Whether a tab was ever there doesn't matter.
- A start that nothing follows is an end if it holds more than people, or unsent text.
- A reply passed over for another, with nothing after it, is listed only if it has a bookmark.
- A search shows every end it finds by itself, not grouped.
- An end is shown under the nearest name and picture at or above it.
- An end's time is when its message was written; a start's, when it was last changed.
- **The last time and size of a character** are those of the states the character is or was in; of a history, of all its
  states.
- **A bookmark** stays at its state, or marks where its line has got to, if the user chose that. Such a one, at an end, goes
  along with what is added there, and to another version when its state is passed over for one that nothing follows. Names
  needn't be unique.
- Replies being written, and automatic ones, belong to the state they answer.

### Messages

Every message names its speaker by character id, the user's messages included. Nothing is worked out from whose history it
is, because it is nobody's, or from a name. A narrator's or unknown speaker's message says so.

`{{char}}` is the speaker. With no speaker it is everyone present, as `{{group}}` is.

A request that gave no reply is no message and no state: it is kept beside the message it was for, or the start, until the
user deletes it, and never reaches a prompt. A copy of the message doesn't take it along. It is erased with the message or
the history, so what comes back from the recycle bin still has it. Per history the store's meta values hold a list of them
(`failed_replies:<history>`), and each answer by itself (`failed_reply:<id>`), up to 48 KB of it: its first 32 and last 16.
Why a reply was cut off is in its `extra.cut_off`, and doesn't count when two messages are compared.

### Sending while a reply is written

The user agreed to these for now. (user)

- **Nothing of the reply has come:** the message goes under what the reply was to follow, and one reply to all of it is
  written instead. Nothing is left of the first.
- **Text has come:** the reply goes on, and the message goes under it at once, without a mark. When the reply is finished,
  the next one starts by itself.
- **Stopping** then keeps what was written and the message, and no reply starts by itself.
- A message always ends up where the user saw it go.

What follows from them, or was chosen to fit them:

- What counts is what the page showed, so it says which reply it showed and whether that had text (`during` of
  `replies.start`).
- A reply is stored as soon as something is said under it, and the rest is added when it ends. So a restart of the server
  loses the rest and the next reply, but no place.
- Reasoning alone isn't text of the reply.
- Who replies is chosen again for each message, so those who were still to speak wait for it. Whom the user asked by name
  stays asked until somebody has replied.
- A reply with something under it isn't swiped or continued automatically.

## Characters

- A character has whichever fields it has. One that was a persona has no greetings, for example.
- **Characters and Personas are two lists** of the same kind of thing. A character is in the list it was made in or
  imported to, and can be in both without a copy. Being in a list doesn't limit what can be done with it: any character
  can be played, and any can be brought in anywhere.
- Where the played character's description goes in the prompt is a setting, and can be stated on a character.
- **Deleting a character:** what goes along "depends what the user's intent behind deleting a character is". (user) So nothing
  is decided for them: they are shown what is linked to the character, and say what goes along. None of it is an answer too.
  What stays keeps the character's messages and name, and the picture unless the user chooses otherwise. What is linked:
  - states nobody else is in and that nothing with somebody else follows; apart from these, such states that follow from ones
    someone else was in. Whoever the user only played doesn't count;
  - states others are in too, or that something with others follows. These go only if named one by one;
  - lorebooks the character links to.

## Deleting

Characters, states, lorebooks and entries go to a recycle bin when they are deleted, and come back from it as they were: a
character with all that went along, an entry with its places. A state goes with what follows it. The bin shows what is in it
and how much space it takes. Only the user empties it, all of it or one thing.

## Lorebooks and entries

- An entry has an id of its own. A lorebook lists entries, each with its place in that lorebook and the number upstream's
  format needs. The same entry can be in several.
- **Editing an entry that is in several** works as changing a state that several lines share does: there is one action to
  change it wherever it is, and one to change it only here, which puts a copy in its place in this lorebook and leaves the
  others alone. (user: not unconditionally everywhere) The editor shows where else it is.
- **Taking an entry out of a lorebook** and **deleting it** are two actions. Taken out of the last thing that holds it, it
  goes to the recycle bin. Both can be undone.
- Relations belong to the lorebook, as their kinds do: the same entry can stand in different relations in two of them.
- A card's own lorebook is a lorebook like any other that its character links to. It goes along when the card is exported.
- What names an entry (sticky, cooldown, activation records) names its id, never a lorebook's name and a number.
- Several lorebooks can have the same name. What names one names its id. Where there is only a name from outside
  (upstream's files, a card's link, a command), it means the character's own lorebook of that name, the main one first; if
  the character has none, the one made first. A card's link to a lorebook that isn't there waits for one of that name.
- Matching reads keys and conditions. Texts are read only for entries that come up, or where another entry looks into them.

## Store

- **What a state holds:** an index by history, key and change gives the states where a key changes. The ones above a state are
  found by depth, without reading the messages between. Values that replies change often are found by walking up instead.
- **Ends:** an index by time, and by history, state they split off at, and time. Adding or deleting a message changes only the
  entries of the ends next to it. The same by character, with one entry for each character of the line.
- When people change at an early point, the ends after it are updated in steps, with a mark that it is under way.
- The log holds everything needed to make the rest again, order, positions and deletions included.

## Conversion

A script kept outside the repo, run once with the server stopped. It reads the old store with the old engine, writes a new
one beside it, and changes nothing in the old one. No code in the app reads the old form.

| Now | Becomes |
|---|---|
| a character's or group's tree | a history with the same id |
| a group's members | present from the start |
| someone who left, but spoke | present from their first message to their last |
| a group's name, picture, tags, favorite | the start's |
| a group's settings and reply settings | stated at the start |
| notes, lorebook, scenario and settings of a chat | held by the state they are set at now |
| what an earlier conversion hung at the end of a chat | stays there; when it was set isn't known |
| a persona | a character with a new id, in the Personas list; its lorebook becomes a linked one |
| a persona's file name that a character also has | gets a new name |
| a message without a recorded persona | keeps its name, speaker unknown |
| a deleted character that still speaks | only a name |
| chats kept when their character was deleted | in the recycle bin, under that character's name |
| `currentChat`, `conversationName`, `conversationActive`, chat variables, `setting:*`, `bundle:*` | dropped; nothing reads them |

- Histories aren't merged, even where their starts are equal.
- Settings of a member's other groups stop applying.
- Ids stay, except where the table says otherwise. Where tabs once left isn't carried over; the lists don't need it.
- What is ambiguous is listed in a report, never guessed. A run that only reports comes first.
- Afterwards the script compares both stores: every message, its text, its place, its speaker and what applies at each end
  of a line.

## Order

**First,** in the app as it is:
1. One place that works out who is present and reads what is needed of them, used by every backend.
2. Who speaks next, and a round of replies, move from the page to the server, given who is present.

**Then together,** since each names states and people the way the others do:
1. Engine: starts, the indexes, entries in several lorebooks.
2. Server: everything addressed by a state, speakers on every message, personas in the library.
3. The conversion.
4. A new chat page. The old one is built around one current character and goes. Until the new one is there, there is no
   working chat on this branch.

**After:** the character list, tags, a list and search of states across characters, and the remaining old pages.
