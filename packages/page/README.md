Shared page components. Each takes values and actions from the owning feature or a compatibility adapter.

`text-box` owns a prompt's value, edit session, native controls, preview, and reader/editor lifetimes.

- External value updates reach an open editor without replacing it.
- Confirm keeps edits; Cancel restores the value from when editing started.
- Clicking an image activates it instead of starting an edit.
- Reader and editor ports each get their own host element and return a cleanup function. Unmounting detaches the
  editor from further value updates.

`packages/features/texts` supplies the reader and the editor.
