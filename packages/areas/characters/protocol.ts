import type { PageSpec } from '@st/protocol';

// Character list page tab. No server area: the list is read through the character repository's routes, and its
// state lives in the tab session's view settings (`character_list/…`).
export const PAGE: PageSpec = { id: 'characters', actsOnChat: false, area: 'right' };
