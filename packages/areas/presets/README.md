Solid owns the four generation-preset surfaces. The server owns their catalogs, selection, and ordering;
`presetsCompat` waits for the generation adapters to apply each received view before an action completes.

Selections are shown and written in the tab's scope: the owner of its chat and the range of levels its settings
level picker states (`settingsArea(...).tabRange`), as the settings area reads and writes them. Choosing a preset
writes only the selection and the values the preset gives, in one write of the settings document, and discards
the overrides of those values at the level it is chosen at.

`public/scripts/preset-manager.js` projects catalogs into the existing generation modules' arrays and name maps,
then calls explicit backend application functions. There are no hidden generation selects, option projections,
MutationObservers, or synthetic select changes. Manager name lookup and selection reads use catalog/settings data,
while its option-value methods retain string indexes for indexed backends and names for keyed backends.

Backend application functions retain provider-specific field handling and extension hooks. Chat Completion waits
for both preset hooks and settings synchronization. The connection-binding option is a server-owned Solid preset control, written at the user level independently
of character or chat sampler overrides, rather than a control hidden with the old preset markup.

Advanced-formatting templates use their family-specific server actions and shared Solid selectors. Existing module
adapters retain the explicit application of those values.

Prompt-manager editing and inspection are composed native Solid dialogs. Editor fields and trigger choices are
local data; Save returns a value snapshot to the controller, while Reset only changes that draft. Quick edits sync
pristine text on the same prompt and preserve unsaved drafts. Role and position use the shared selector, and triggers
use explicit checkboxes. Marker text remains read-only, and source information is rendered from a snapshot.

Inspection messages are plain data rendered with native disclosure controls, including empty reports; no HTML
strings populate the inspector. Pending inspection answers cannot replace newer dialogs. Closed surfaces release
their roots and controller references. Prompt deletion, import and order-reset confirmations capture their settings
and target before awaiting a response. Prompt-list rendering, footer actions and ordering remain in the controller.
