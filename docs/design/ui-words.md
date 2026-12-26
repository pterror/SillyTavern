# Words in the UI

The words the pages use, so that one thing has one name everywhere. The data model behind them is in `data.md`.

## Rules

- **Something one presses or picks** (a button, menu entry, tab, title, field or setting label) is a short name, not a
  sentence: "Add Character", never "Add somebody from here on".
- **Where upstream has the control, its label is the default**, in upstream's own spelling and case ("Swipe left",
  "Bypass status check", "Ban EOS Token"). `public/locales/` is keyed by upstream's English text.
- **A new name is written the way upstream names things**, in Title Case: "Add Lorebook", "Delete From Here".
- **Something one reads** (a notice, question, help text, placeholder) is a sentence, and a short one: "Message
  deleted.", never an account of what happened and what follows from it.
- **There is no chat** (`data.md`), so no label says there is one. Upstream's "chat" for the messages is "messages" or
  "history" here. It stays only in names of formats and services: Chat Completion, Chat Start, New Group Chat.

## Words

| Word | Is | Not |
|---|---|---|
| swipe | an alternative reply or greeting at one place; "Swipe left", "Swipe right", "All Swipes" | version |
| branch | lines that part ways after a message; "Create Branch" | ending |
| line | a state and all above it, where a change must say which lines it applies to: "Delete from This Line Only" | |
| history | what is listed in Recent History and the recycle bin; the settings level of what is set at a message | chat, chat history |
| message | one entry of a line | |
| bookmark | a mark at a state | checkpoint |
| character | anyone who can be present, a persona included | somebody, people |
| Add / Remove / Mute / Unmute Character | who is present from a message on | "have somebody leave" |
| persona | a character in Personas; "Add to Personas", "Remove from Personas" | "put in", "take out" |
| lorebook | a world as characters, messages and settings use it; "Add Lorebook", "Primary Lorebook" | book |
| world | the same thing on the Worlds page (`worldbuilding.md`: the UI says "World") | |
| Author’s Note | text inserted into the prompt from a message on | note |
| override | what a message sets in place of a character's or a setting's value: "Scenario Override", "Add Override" | "set something" |
| In Effect | the list of what is set at a message | "what applies here" |
| external media | pictures and other media loaded from other sites; "Allow External Media", "Forbid External Media" | pictures from other sites, outside media |
| Impersonate | the model writes the user's message | "write my message" |
| Regenerate, Continue, Stop | as upstream | |
| Auto Mode | replies follow each other without being asked for | "replies go on by themselves" |
| prompt | what is sent; "View Prompt", "Next Prompt", "Raw Prompt", "Itemization" | |
| At Depth | a place in the prompt counted in messages from the end (upstream: "In-chat @ Depth") | among the messages |
| Depth, Role, Position, Order | of anything placed in a prompt | "messages below it", "said by", "where" |
| Enabled | a switch for whether something is used | "in use", "send it" |
| preset: Apply, Active | a preset is applied at a level and then active there | switched on |
| Delete Permanently | deleting from the recycle bin | delete for good |
| recycle bin | where deleted things go first | |
| Name Look | how a name is drawn (`name-styles.md`) | name style |
| Duplicate Tab | a second tab of the same page | |
| removed, added, deleted, changed | in notices: "Character removed.", "Swipe deleted." | "is gone", "no longer applies from there on" |

Setting labels are upstream's: Context Size, Max Response Length, Streaming, Multiple swipes per generation, Logit
Bias, CFG Scale, Custom Stopping Strings, Start Reply With, Post-History Instructions, Instruct and Context template
fields (User Message Prefix, Story String Suffix, Chat Start, Example Separator), and the samplers' names.
