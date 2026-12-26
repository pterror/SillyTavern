# Tabs

- The window is one split area: panes, each with its own strip of tabs. Dragging a tab to an edge of a pane splits it
  there, as in VS Code. (user: "yes window itself splits")
- A tab can hold such a split area too ("tabs can hold 'just' a window too no?", user). So an arrangement to keep and
  switch to is a tab whose content is another window; there is no separate layout kind of tab, and no built-in modes.
  Not built: today only a layout tab can be split, from the tab's menu.
- A layout is a grid, not a tree of splits: a line shared by several groups moves them all, as in a spreadsheet.
- One connection per window, carrying every tab's actions and pushes. Not one per tab: they would each hold what they
  share, and a window's changes would no longer arrive in one order.

What a tab shows (in discussion, December 26; not built):

- It should replicate what SillyTavern's character panel does next to a chat, "without specialcasing" (user).
- "modulation" (user): what a page shows is an input. It has a value, and a signal can be plugged into it.
- The tab one is in "*is* a signal" (user), not a rule. Signals chain: tab I'm in → who is speaking → the editor's character.
- "latch" (user): an input keeps its last value while there is no signal, as when one clicks into the editor itself.
- A constant is a program too: "the editor's associated character is arguably a program that is a constant" (user);
  "program as in it's a programming language, they're closer to expressions" (user). So an input takes an expression, of
  which a constant is the simplest. A program is composed of them.
- "an ast, PLEASE no dsls" (user): an expression is stored and edited as a tree of plain data, a union
  discriminated by `type` (not externally tagged, user), and refers to things by id:
  `{ type: 'latch', of: { type: 'get', of: { type: 'here' }, field: 'speaking' } }`. There is no text syntax to parse;
  macros people type or import become such trees at the edge (Claude).
- A chat tab's point in the story is an input as well. SillyTavern opens characters into the one tab by default; Ctrl+click
  must not update that tab (user). So the signal is the plain click, not what is selected (Claude).
- An editor can track one specific tab instead of the tab one is in (user).
- Preset compositions, or programs, for SillyTavern's default behavior and others; "we should be able to replicate multiple
  apps" (user). The app's own are made the same way as the user's; loading one is a starting point, not a mode.
- Claude's conclusions: keeping a tab on a thing replaces its expression with the constant it gives now; `actsOnChat`,
  `target`, `lastChat` and preview tabs are such expressions, hard-wired, and go; the default is SillyTavern's: a character
  list, a chat tab taking its clicks, an editor following the tab one is in.
- `latch` and clicks depend on what happened before, so expressions have values over time, and what a latch holds is stored
  (Claude). It should be one kind of expression, also for macros, lorebook conditions and trackers later, starting small (Claude).
- Open: how one sees and changes expressions; whether programs are the same thing as presets; whether what clicks do, which buttons
  show and how things look take expressions too. Claude's proposal: as a direction yes, starting with what tabs show.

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
