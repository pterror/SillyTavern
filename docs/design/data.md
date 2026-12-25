# Characters, histories and lorebooks

What the app stores and how the parts belong together. The prompt built from it is in `prompt-model.md`, the worldbuilding
page in `worldbuilding.md`, and how pages get at it in `client-server.md`.

Lines marked (user) are the user's decisions. The rest follows from them or was chosen to fit them, and can change.

## Aims

- Personas are characters. Groups aren't a thing of their own. (user)
- Characters can join and leave any chat at any point. (user)
- History is states and links between them. No history belongs to a character. (user)
- Inventories, pregnancies, stats and the like must be possible without the app special-casing any of them. (user) So
  anything can have facts, points in the history hold them, and the app never knows what they mean.
- Nothing loads a whole thing where a part is needed. (user) No operation returns "the character" or "all settings": a
  read names the fields it wants, for as many things as it wants.

## Histories

A history is a **start** and everything that follows it. Each point after the start is a message. A point says what it
follows; several may follow the same one, and those are alternatives. A chat is the line from a point back to the start.

- **The start has no text.** It holds who is there before anything is said. The greetings are the alternatives right after
  it: those of everyone present, used or not. Chats begun from the same greeting part ways after it.
- **A new chat** uses the start of an existing history when everything the start holds is equal, else it makes a new one.
  If several are equal, it uses the one last used. A history with a name, a picture, tags or the favorite mark isn't used,
  because the new chat would show them.
- **Bringing someone in** changes the point one is at, so it holds on that branch from there on. Changing the people at an
  empty start is choosing another start. The one left is erased if nothing was written there, no tab is there and
  nothing describes it.
- **A history can have a name, a picture, tags and a favorite mark,** as anything in the library can. They describe it.
  They don't apply to anything in it.

### What a point holds

What a point holds applies from there on, on that branch, until a later point changes it. Each item has a key of its own,
so changing one leaves the others alone.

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

### Messages

Every message names its speaker by character id, the user's messages included. Nothing is worked out from whose history it
is, because it is nobody's, or from a name. A narrator's or unknown speaker's message says so.

`{{char}}` is the speaker. With no speaker it is everyone present, as `{{group}}` is.

## Characters

- A character has whichever fields it has. One that was a persona has no greetings, for example.
- **Characters and Personas are two lists** of the same kind of thing. A character is in the list it was made in or
  imported to, and can be in both without a copy. Being in a list doesn't limit what can be done with it: any character
  can be played, and any can be brought into a chat.
- Where the played character's description goes in the prompt is a setting, and can be stated on a character.
- A character's chats are those it is or was in, found by an index, newest first.
- **Deleting a character** deletes the chats no other character is in, the user's own not counted. (user) A chat with others
  in it stays, and keeps the character's messages and name, and its picture unless the user chooses otherwise. It goes when
  the last of its characters does.

## Deleting

Characters, chats, lorebooks and entries go to a recycle bin when they are deleted, and come back from it as they were: a
character with the chats deleted with it, an entry with its places. The bin shows what is in it and how much space it
takes. Only the user empties it, all of it or one thing.

## Lorebooks and entries

- An entry has an id of its own. A lorebook lists entries, each with its place in that lorebook and the number upstream's
  format needs. The same entry can be in several.
- **Editing an entry that is in several** works as editing a message that several chats share does: there is one action to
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

- **State at a point:** an index by history, key and change gives the points where a key changes. The ones above a point are
  found by depth, without reading the messages between. Values that replies change often are found by walking up instead.
- **A character's chats:** an index by character, last activity and end of the line. A message writes one entry for each
  character present.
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
| a group's name, picture, tags, favorite | the history's |
| a group's settings and reply settings | stated at the start |
| notes, lorebook, scenario and settings of a chat | held by the point they are set at now |
| what an earlier conversion hung at the end of a chat | stays there; when it was set isn't known |
| a persona | a character with a new id, in the Personas list; its lorebook becomes a linked one |
| a persona's file name that a character also has | gets a new name |
| a message without a recorded persona | keeps its name, speaker unknown |
| a deleted character that still speaks | only a name |
| chats kept when their character was deleted | in the recycle bin, under that character's name |
| `currentChat`, `conversationName`, `conversationActive`, chat variables, `setting:*`, `bundle:*` | dropped; nothing reads them |

- Histories aren't merged, even where their starts are equal.
- Settings of a member's other groups stop applying in a chat.
- Ids stay, except where the table says otherwise. Activity keeps its order.
- What is ambiguous is listed in a report, never guessed. A run that only reports comes first.
- Afterwards the script compares both stores: every message, its text, its place, its speaker and what applies at each end
  of a line.

## Order

**First,** in the app as it is:
1. One place that works out who is present and reads what is needed of them, used by every backend.
2. Who speaks next, and a round of replies, move from the page to the server, given who is present.

**Then together,** since each names chats and people the way the others do:
1. Engine: starts, the indexes, entries in several lorebooks.
2. Server: chats addressed by a point, speakers on every message, personas in the library.
3. The conversion.
4. A new chat page. The old one is built around one current character and goes. Until the new one is there, there is no
   working chat on this branch.

**After:** the character list, tags, a list and search of chats across characters, and the remaining old pages.
