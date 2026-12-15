A preset is a level of settings, read only where a place switches it on (see `docs/design/settings.md`). This area
lists them: `PresetList` creates, renames, deletes, imports and exports presets. Switching one on or off is the
settings level slider's (`settings.switch`), at the top of the tab's range.

`presets.all.switchOn` switches a preset on at the top of the tab's range, first; that level's own statements still
win. The NovelAI model's default preset is switched on so. A file `presets.upstream.import` brings in is switched on
the same way, and that level's own statements of the settings it states are taken back, so what it gives shows.

`presets.upstream.import` and `presets.upstream.export` are Advanced Formatting's master import and export
(`public/scripts/preset-manager.js`), upstream's formatting files and text completion preset, and the User Settings'
theme import and export (`public/scripts/power-user.js`). A file imported writes its values into the preset with its
name, which is then applied; an export holds each kind's settings as the tab's range resolves them, named by the
first preset read that gives them.

Prompt-manager editing and inspection are composed native Solid dialogs. Editor fields and trigger choices are
local data; Save returns a value snapshot to the controller, while Reset only changes that draft. Quick edits sync
pristine text on the same prompt and preserve unsaved drafts. Role and position use the shared selector, and triggers
use explicit checkboxes. Marker text remains read-only, and source information is rendered from a snapshot.

Inspection messages are plain data rendered with native disclosure controls, including empty reports; no HTML
strings populate the inspector. Pending inspection answers cannot replace newer dialogs. Closed surfaces release
their roots and controller references. Prompt deletion, import and order-reset confirmations capture their settings
and target before awaiting a response. Prompt-list rendering, footer actions and ordering remain in the controller.
