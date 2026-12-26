Shared page components. Each takes values and actions from the owning feature or a compatibility adapter.

`text-box` owns a prompt's value, edit session, native controls, preview, and reader/editor lifetimes.

- External value updates reach an open editor without replacing it.
- Confirm keeps edits; Cancel restores the value from when editing started.
- Clicking an image activates it instead of starting an edit.
- Reader and editor ports each get their own host element and return a cleanup function. Unmounting detaches the
  editor from further value updates.

`packages/features/texts` supplies the reader and the editor. The textarea adapter of
`public/scripts/text-box-editor.js` keeps the existing settings/form APIs working:

- Writing the `value` property or firing a native `input` event publishes the value; reading `value` returns the
  current value.
- Editor changes update the textarea and fire `input`, so existing persistence runs.
- Group join templates also use it.
- Disposal restores the textarea's `value` property and removes the root. Widget loads and macro answers that finish
  after disposal do nothing.
- The widget ports also work without a textarea.

`expanded-text` owns its editor host and optional macro preview. It can share the value with an inline prompt without
replacing that prompt's open editor. `editor-layer` combines native controls with scoped focus actions; inside a
modal, expanded controls use a nested native dialog instead. Closing either disposes its widget and any pending
preview. Legacy expand buttons only identify their source and provide value/change ports. Focus-action lookup stops
at native modal boundaries, and closing a dialog refocuses the control that opened it if still connected, so Escape
closes the preview before the editor behind it.

`macro-preview` shows a native dialog for a captured text value, with loading, retry and error states. The result is
rendered as plain text, and requests that finish after disposal are ignored. Expanded editors use this component.
