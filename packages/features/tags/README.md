The tag manager is a page of its own (`protocol.ts` `PAGE`, opened as a tab), drawn on the kit over the existing tag
controller in `public/scripts/tags.js`. The controller keeps server queries, cursor paging, pinned rows, tag edits and
cross-tab changes. It publishes `ManagerView` snapshots through `tagManagerUi().attach` and takes `ManagerPorts`; the
page never fetches or touches storage.

`TagManager` is a `Split`: the tags in a windowed, reorderable `Collection`, with search and order above it, and the
chosen tag's detail beside it (name, folder, whether it shows on character cards, its count, its name look, Delete).
Rows load forward as the list scrolls and stay loaded. Tags created or renamed here stay at the top, marked "Kept at
the top", while their own place isn't loaded. In your own order Alt+Arrow (Home, End) or a drag moves a tag; the move
shows until the server answers and goes back if it refuses. Edits reject when they weren't stored, and the field
shows why.

Delete with merge (`DeleteTag`), prune and restore questions and the restore report (`Maintenance`) and the import
picker (`ImportTags`) are kit `Dialog`s, each drawn until it answers. The merge target is searched on the server.

`AssignTags` is one `Picker multiple` over the assigned tags: a search finds tags by name, and what is typed and not
found becomes a new tag. It serves the character and group editors and the new-character form; `FindTag` is the
single search of bulk tagging. `TagBadges` is the collapsed preview of a character's tags: read-only names in their
looks.
