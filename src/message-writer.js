import { playedAt } from './played.js';
import { pointOfSession } from './settings-places.js';

/**
 * @param {import('./chat-request.js').ChatContext} chat
 * @returns {Promise<import('./held.js').Point>} where the tab is in the chat; its start while the tab is elsewhere
 */
export async function pointOfTab({ store, tree, tab }) {
    const at = await pointOfSession(store.chats, tab.actsFor);
    return at?.tree === tree ? at : { tree, at: null };
}

/**
 * @param {import('./chat-request.js').ChatContext} chat
 * @param {'model' | 'person' | 'upstream'} [origin]
 * @returns {Promise<import('./message-authorship.js').MessageWriter>}
 */
export async function messageWriter(chat, origin = 'person') {
    const { id } = await playedAt(chat.directories, { point: await pointOfTab(chat), tab: chat.tab });
    return { origin, persona: id === null ? null : String(id) };
}
