Shared page surfaces receive values and injected actions from their owning areas or compatibility adapters.

`text-box` owns a prompt's value, edit session, native controls, preview and reader/editor lifetimes. External
updates reach an existing editor without replacing it. Confirm keeps edits; Cancel restores the session's original
value. Image activation precedes click-to-edit. Reader and editor ports receive dedicated hosts and return cleanup;
unmounting a surface detaches the editor from future value updates.

`public/scripts/text-box-editor.js` supplies the existing macro reader and CodeMirror widgets. Its textarea adapter
preserves existing settings/form APIs: property writes and native input events publish data, reads return current
surface data, and editor changes mirror values and emit input events for persistence. This adapter also serves group
join templates. Disposal restores the source's value property and removes the root; pending widget loads and macro
answers cannot paint a disposed host. The widget ports also serve data-backed surfaces without a textarea.

`expanded-text` owns its editor host and optional macro preview. It can share value data with an inline prompt
without replacing that prompt's active editor. `editor-layer` composes native controls and scoped focus actions;
expanded controls inside a modal use a nested native dialog instead. Closing either surface disposes its widget
and pending preview work. Legacy expand controls only identify their source and provide value/change ports.
Focus-action lookup stops at native modal boundaries, and dialog disposal restores the connected opening control,
so Escape dismisses the preview before the editor behind it.

`macro-preview` opens a native dialog around a captured text value, with loading, retry and error states. Returned
text renders literally, and requests completing after disposal cannot change the page. Expanded editors compose
this same surface; the old delegated standalone preview adapter has no remaining callers and is removed.
