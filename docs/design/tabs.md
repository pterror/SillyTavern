# Tabs

- Arrangements are layout tabs the user makes, so switching arrangement is switching tab; there are no built-in modes.
- A layout is a grid, not a tree of splits: a line shared by several groups moves them all, as in a spreadsheet.
- One connection per window, carrying every tab's actions and pushes. Not one per tab: they would each hold what they
  share, and a window's changes would no longer arrive in one order.

What a tab shows (in discussion, December 26; not built):

- It should replicate what SillyTavern's character panel does next to a chat, "without specialcasing" (user).
- "modulation" (user): what a page shows is an input. It has a value, and a signal can be plugged into it.
- The tab one is in "*is* a signal" (user), not a rule. Signals chain: tab I'm in → who is speaking → the editor's character.
- "latch" (user): an input keeps its last value while there is no signal, as when one clicks into the editor itself.
- Claude's conclusions: holding the latch replaces a separate "fixed" mode; `actsOnChat`, `target` and `lastChat` are one
  such patch, hard-wired, and go; the default layout has an editor next to the chat with this patch plugged in.
- Open: how one sees and changes what is plugged in; whether every value in the app is such an input, settings included.

Rejected:

- An editor built into the chat, or a side of the app where a page stays open: see layouts above.
- Two kinds of tab, one fixed to a thing and one following the last used tab.
- Fixed regions (main, left, right, bottom) that pages declare a default for: pages were squeezed into side panels, and
  each region needed its own show, hide, size and narrow-width rules.
- Side panels that take #sheld's space when pinned: a second layout system beside the tabs.
- One live chat whose state is swapped on tab switch: background tabs couldn't stream, and every switch would save and
  restore every piece of state.
- A tab cap: it hides a memory cost instead of fixing it where the memory goes.
- Drafts in localStorage: drafts are server state.
