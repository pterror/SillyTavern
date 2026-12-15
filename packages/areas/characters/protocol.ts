import type { PageSpec } from '@st/protocol';

// The character list as a page tab. It has no area of its own on the server: its list is read through the character
// repository's routes and kept in its tab's session's view settings (`character_list/…`).
export const PAGE: PageSpec = { id: 'characters', actsOnChat: false, area: 'right' };
