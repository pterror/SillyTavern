# Editor

One editor component for every text field that goes into the prompt: card fields, messages, reasoning, the chat box,
greetings and other alternatives, worldbuilding text, prompt manager prompts, notes, persona description.

## Model

- The text is the source of truth, exactly as written: the prompt is that text. The editor draws over it and never
  changes it to draw it.
- CodeMirror with a lezer markdown grammar; the syntax tree keeps every character and is reparsed incrementally. A
  document tree (ProseMirror) would be a second copy of the text.
- How text looks is defined once: one set of styles for message text, applied by one class to rendered messages and
  every editor, separate from the box around a message (border, padding). No copying of computed styles.
- The core goes in interact (text as truth, drawing from a lossless syntax tree, dimmed marks, the reader, commands,
  extension points; its `docs/design.md`, Editor). The app's own syntax (macros, slash commands) and how its text is
  synced are extensions kept in the app.

## Editing and reading

- An editor shows formatting marks dimmed, in place, always; the cursor moves through them as characters. Typing a
  mark changes nothing around it, but typing a closing mark that is already next steps over it.
- A reading surface shows no marks. Both are drawn from the same syntax tree and styles through one table mapping each
  syntax node to its element and classes.
- Going from reading to editing is an explicit action (Edit, a key) or a gesture: a click when click to edit is on, a
  double-click when it is off. Never focus. A click something else handles (a link, a `<summary>`, a lore mark) starts
  no edit.
- A macro is one token: a pill showing its value, deleted whole by Backspace; `{{` opens suggestions. A value known only
  when sent shows what the macro is ("Filled in when sent").
- Every surface that shows a message, and every other place that drew markdown (card field previews, creator's notes,
  slash command output), draws through the reader; `marked`, `messageFormatting` and fragment rendering are replaced,
  not kept beside it. The app's own messages (help, the welcome screen) are the page's HTML, not chat text.

## Commands

Every action is a command, reachable from the toolbar, right-click, the palette and keys (from `~/git/cyoa`'s design).
Each button's tooltip shows its key; holding Ctrl shows every shortcut. With nothing selected, formatting buttons are
switches for what's typed next. On a touch screen the toolbar sits above the on-screen keyboard. The chat box is
always an editor, toolbar included, so it never reflows; other fields show their toolbar when editing begins.
Slash-command suggestions use the same mechanism as macro suggestions. Find and replace moves over unchanged; its
redesign is a backlog item.

## Stored text and the screen

Nothing rewrites stored text to draw or edit it.

- The editor opens and saves the text exactly: no trimming, no greeting swap, no macros filled in. A text stored with
  `\r\n` is kept until it is edited, then saved with `\n`.
- Reasoning is split from a reply once, when it arrives, never on an edit. Streaming appends nothing; the incremental
  parse draws an unclosed mark as unclosed.
- The screen shows the stored text. `display_text` and `reasoning_display_text` are not drawn (only upstream
  extensions write them) and are read on import only. Hiding the reply prefix and the speaker name goes: both hide text
  the model receives.
- **Who wrote the text decides whether macros are filled.** Text a model generated is content: a macro in it is shown
  and sent as written. Macros are filled only in text a person wrote: card fields, greetings, the person's own messages,
  and any message a person edited. The store records it at the write (`extra.generated`, the ranges the model wrote);
  a message that records none is told by the marks upstream's generation leaves.
- A macro's value is its scope's: the chat or card the text is in, the speaker it is from, and the persona it was
  written with (recorded at the write that stores it). The prompt fills in the same values (`src/message-scope.js`).
- The page holds one set of values per scope (`public/scripts/macro-values.js`), and every view of a text draws from it,
  so no view can show fewer values than another. Answers carry values by scope, never per message, and never stored.
  An action that may change every value (a settings change, a card field saved) is answered with the values of every
  macro the page holds, which replace the page's, so a persona switch redraws everything without a request of its own.
- A macro whose value varies (`{{random}}`, `{{roll}}`, `{{pick}}`, the clock) has its value chosen once, at the write
  that stores the message, and kept beside the text (`extra.fixed_macros`), so the prompt is the same each time and the
  screen shows what was sent.
- Macros in HTML blocks and code use the same macro rule; a value is inserted as text, never markup.
- Drawing is syntax in the one grammar, not passes over HTML: dialogue quotes, line breaks, emoji shortcodes, image
  sizes, escaped lines, reasoning markers. Inline HTML has one policy (drawn or shown as text, classes prefixed, styles
  scoped, external media, links in a new tab).
- Overlays are ranges over the source text, drawn as decorations: lore marks (activation reports ranges in the text it
  read, so nothing is rendered twice), search matches, code highlighting, fade-in of streamed text.

## Open questions

- Which commands a bar beside the selection holds, and how a person chooses the toolbar's. Until decided, the toolbar
  holds what the person's `editor_toolbar` setting lists, else every formatting command and find and replace; there is
  no bar beside the selection.
