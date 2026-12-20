import type { PageSpec } from '@st/protocol';

// The tag manager is a page of its own, opened as a tab; the old page's tag controller (public/scripts/tags.js)
// fills it, so the server holds no view or action for it.
export const PAGE: PageSpec = { id: 'tags', actsOnChat: false };
