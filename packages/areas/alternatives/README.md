Alternatives owns its dialog, rows, search controls, reader hosts, editor hosts and confirmation UI in Solid. The
existing chat text engine and CodeMirror editor are widgets mounted into supplied hosts; their ports return update,
focus and disposal operations, never DOM elements for the parent to move or replace.

Each row's text surface starts with plain text and mounts its shared reader when lazy drawing requests it. Paint
requests copy match ranges and keep an immutable stamp, so updates to the live search view cannot masquerade as
already drawn highlights. Drawing completes synchronously before row measurement. Context changes (speaker, role
or macro values) replace and dispose the reader; normal text/match updates retain it. Disposed surfaces reject later
draws. The dialog's observers and scheduled background work stop with their owner, including late open/cache answers.

Initial placement settles before the first frame. Background drawing preserves the current alternative's position
as rows above it acquire their rendered heights. Existing bounded initial mounting, idle drawing, search marking,
token counts, offline list cache and server-side greeting/message operations remain in place.
