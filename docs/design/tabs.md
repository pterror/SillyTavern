# Tabs

- Tabs, groups and splits follow VS Code's editor area; pinned side panels take their space as VS Code's side bar does.
- One stream per window, carrying every tab's pushes (`ViewPush.session`): browsers use HTTP/2 only over TLS, and most
  installs are plain-HTTP localhost or LAN, limited to about 6 HTTP/1.1 connections per origin across all browser
  tabs. A stream per tab, or an open response per generation, would starve the page.

Rejected:

- One live chat whose state is swapped on tab switch: background tabs couldn't stream, and every switch would save and
  restore every piece of state.
- A tab cap: it hides a memory cost instead of fixing it where the memory goes.
- Drafts in localStorage: drafts are server state.
