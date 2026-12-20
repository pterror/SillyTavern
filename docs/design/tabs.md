# Tabs

- Arrangements are layout tabs the user makes, so switching arrangement is switching tab; there are no built-in modes.
- A layout is a grid, not a tree of splits: a line shared by several groups moves them all, as in a spreadsheet.
- One stream per window, carrying every tab's pushes (`ViewPush.session`): browsers use HTTP/2 only over TLS, and most
  installs are plain-HTTP localhost or LAN, limited to about 6 HTTP/1.1 connections per origin across all browser
  tabs. A stream per tab, or an open response per generation, would starve the page.

Rejected:

- Fixed regions (main, left, right, bottom) that pages declare a default for: pages were squeezed into side panels, and
  each region needed its own show, hide, size and narrow-width rules.
- Side panels that take the main area's space when pinned: a second layout system beside the tabs.
- One live chat whose state is swapped on tab switch: background tabs couldn't stream, and every switch would save and
  restore every piece of state.
- A tab cap: it hides a memory cost instead of fixing it where the memory goes.
- Drafts in localStorage: drafts are server state.
