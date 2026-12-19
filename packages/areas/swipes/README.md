Swipes renders its dialog, rows, search controls, reader and editor hosts, and confirmation UI in Solid. The chat
text engine and the CodeMirror editor are widgets mounted into hosts Swipes supplies; their ports return update, focus
and dispose operations, never DOM elements for the parent to move or replace.

Each row's text surface starts as plain text and mounts the shared reader when lazy drawing requests it. Paint
requests copy their match ranges and carry an immutable stamp, so later changes to the live search view can't pass as
already-drawn highlights. Drawing completes synchronously before rows are measured. Context changes (speaker, role or
macro values) dispose and replace the reader; text and match updates reuse it. A disposed surface rejects later draws.
The dialog's observers and scheduled background work stop with their owner, including late open/cache responses.

Initial placement settles before the first frame. Background drawing keeps the current swipe in place as rows above it
get their rendered heights. Other behavior: bounded initial mounting, idle drawing, search marking, token counts, an
offline list cache, and server-side greeting/message operations.
