Shared page surfaces receive values and injected actions from their owning areas or compatibility adapters.

`text-box` owns a prompt's value, edit session, native controls, preview and reader/editor lifetimes. External
updates reach an existing editor without replacing it. Confirm keeps edits; Cancel restores the session's original
value. Image activation precedes click-to-edit. Reader and editor ports receive dedicated hosts and return cleanup;
unmounting a surface detaches the editor from future value updates.

`public/scripts/text-box-editor.js` supplies the existing macro reader and CodeMirror widgets. Its textarea adapter
preserves existing settings/form APIs: property writes and native input events publish data, reads return current
surface data, and editor changes mirror values and emit input events for persistence. This adapter also serves group
join templates and transient override dialogs. Disposal restores the source's value property and removes the root;
pending widget loads and macro answers cannot paint a disposed host. Expanded legacy editors remain explicitly
owned widgets in their existing layer adapter.
