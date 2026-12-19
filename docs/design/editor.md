# Editor

One editor component for every text field that goes into the prompt: card fields, messages, reasoning, the chat box,
greetings and other swipes, worldbuilding text, prompt manager prompts, notes, persona description.

## Model

- The stored text is the source of truth: the prompt is that text. The editor draws over it and never changes it to
  draw it.
- CodeMirror with a lezer markdown grammar: the syntax tree keeps every character and reparses incrementally. Not
  ProseMirror: its document tree would be a second copy of the text.
- Text styles are defined once: one class applies the message text styles to rendered messages and every editor,
  separate from the message box (border, padding). No copying of computed styles.
- The core goes in interact (text as truth, drawing from a lossless syntax tree, dimmed marks, the reader, commands,
  extension points; see interact's `docs/design.md`, Editor). App syntax (macros, slash commands) and text sync are
  app-side extensions.

## Editing and reading

- The editor always shows formatting marks dimmed, in place; the cursor moves through them as characters. Typing a
  mark changes nothing around it; typing a closing mark that is already next steps over it.
- The reader shows no marks. Editor and reader draw from the same syntax tree and styles, through one table mapping
  each syntax node to its element and classes.
- Reading to editing takes an explicit action (Edit, a key) or a gesture: click when click-to-edit is on, double-click
  when off. Never on focus. A click handled by something else (a link, a `<summary>`, a lore mark) starts no edit.
- A macro is one token: a pill showing its value, deleted whole by Backspace; `{{` opens suggestions. A value known
  only at send time shows "Filled in when sent".
- Every surface that shows a message or drew markdown (card field previews, creator's notes, slash command output)
  draws through the reader; it replaces `marked`, `messageFormatting` and fragment rendering. App messages (help, the
  welcome screen) are page HTML, not chat text.

## Commands

Every action is a command, reachable from the toolbar, right-click, the palette and keys (design from `~/git/cyoa`).
A button's tooltip shows its key; holding Ctrl shows every shortcut. With nothing selected, formatting buttons toggle
the format of what's typed next. On touch screens the toolbar sits above the on-screen keyboard. The chat box is
always an editor, toolbar included, so it never reflows; other fields show their toolbar when editing starts.
Slash-command suggestions use the macro suggestion mechanism. Find and replace moves over unchanged; its redesign is a
backlog item.

## Stored text and the screen

Nothing rewrites stored text to draw or edit it.

- The editor opens and saves the text exactly: no trimming, no greeting swap, no macros filled in. `\r\n` text stays
  until edited, then saves with `\n`.
- Reasoning is split from a reply once, on arrival, never on edit. Streaming appends nothing; the incremental parse
  draws an unclosed mark as unclosed.
- The screen shows the stored text. `display_text` and `reasoning_display_text` are not drawn (only upstream extensions
  write them); import reads them. Remove hiding the reply prefix and the speaker name: both hide text the model
  receives.
- **Authorship decides macro filling.** Model-generated text is content: macros in it are shown and sent as written.
  Macros are filled only in text a person wrote: card fields, greetings, the user's messages, and any message a person
  edited. The store records authorship at write time (`extra.generated`, the ranges the model wrote;
  `src/message-authorship.js`); a message without it is judged by the marks upstream's generation leaves.
- A macro takes its scope's value: the chat or card the text is in, the speaker, and the persona at the write that
  stored it. The prompt fills the same values (`src/message-scope.js`).
- The page holds one value set per scope (`public/scripts/macro-values.js`); every view of a text draws from it, so no
  view shows fewer values than another. Answers carry values per scope, never per message, never stored. An action
  that may change every value (a settings change, a saved card field) answers with the values of every macro the page
  holds, replacing the page's, so a persona switch redraws everything with no extra request.
- A varying macro (`{{random}}`, `{{roll}}`, `{{pick}}`, the clock) gets its value once, at the write that stores the
  message, kept in `extra.fixed_macros`, so the prompt is stable and the screen shows what was sent.
- Macros in HTML blocks and code follow the same rule; values are inserted as text, never markup.
- Drawing is grammar syntax, not passes over HTML: dialogue quotes, line breaks, emoji shortcodes, image sizes, escaped
  lines, reasoning markers. Inline HTML has one policy (drawn or shown as text, classes prefixed, styles scoped,
  external media, links in a new tab).
- Overlays are decorations over source ranges: lore marks (activation reports ranges in the text it read, so nothing
  renders twice), search matches, code highlighting, streamed-text fade-in.

## Open questions

- Which commands go in a bar beside the selection, and how the user picks toolbar commands. Until decided, the toolbar
  holds the `editor_toolbar` setting's list, else every formatting command plus find and replace; there is no
  selection bar.
