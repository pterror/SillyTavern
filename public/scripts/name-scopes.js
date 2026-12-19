// Name-style scopes, one per legacy-page surface that renders names. The server tracks each scope's names per tab and
// pushes updates to it when a name style is edited.
export const LIST_NAME_STYLES = 'page.characters';
export const CANDIDATE_NAME_STYLES = 'page.groupCandidates';
export const CHAT_NAME_STYLES = 'page.chat';
export const CHAT_LINKS_NAME_STYLES = 'page.chatLinks';
export const PERSONA_NAME_STYLES = 'page.personas';
export const CHATS_NAME_STYLES = 'page.chats';
// One scope for all tags, wherever they render, since the page keeps a single tag store.
export const TAG_NAME_STYLES = 'page.tags';
