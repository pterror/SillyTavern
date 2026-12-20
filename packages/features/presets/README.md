A preset is a settings level that only applies where something switches it on. This
feature manages the list: `PresetList` is the Presets page (`page/`, on the kit), which creates, renames, deletes,
imports, exports and edits presets, and switches one on or off at the top of the tab's range (`settings.switch`). A
preset is edited as the level it is: its detail draws the settings it states as settings controls writing at its level,
and a picker adds one (the settings feature's `LevelSettings`, given by the composition root). The level range has
no preset positions: a preset's values show at the level switching it on. `PagePresets` switches on the presets a
settings page offers.

`presets.all.switchOn` switches a preset on first at the top of the tab's range; that level's own statements still
win. The NovelAI model's default preset is switched on this way. `presets.upstream.import` switches its preset on the
same way, and also removes that level's statements of the preset's settings so the imported values take effect.

`presets.upstream.import` and `presets.upstream.export` back Advanced Formatting's master import and export
(`public/scripts/preset-manager.js`), upstream's formatting files and text completion preset, and User Settings' theme
import and export (`public/scripts/power-user.js`). An import writes the file's values into the preset of the same
name, then applies it. An export holds each kind's settings as the tab's range resolves them, named after the first
preset in the range that sets them.

The prompt manager's editor and inspector (`drawer/`) are Solid dialogs on the old JSX until the drawers go. Editor fields and trigger choices are local
state; Save hands a value snapshot to the controller, and Reset only changes the draft. Quick edits sync pristine text
of the same prompt and keep unsaved drafts. Role and position use the shared selector; triggers are explicit
checkboxes. Marker text is read-only, and source information renders from a snapshot.

Inspection messages are plain data rendered with native disclosure controls, empty reports included; the inspector
uses no HTML strings. A pending inspection answer never replaces a newer dialog. Closed dialogs release their roots
and controller references. Delete, import and order-reset confirmations capture their settings and target before
awaiting the answer. The controller keeps prompt-list rendering, footer actions and ordering.
