import { pointOfSession } from './settings-places.js';
import { readSettingsFor, settingsContextOf } from './settings-reads.js';

/**
 * Who the user plays next: the tab's `persona` setting.
 * @param {import('./users.js').UserDirectoryList} directories
 * @param {{ point: import('./held.js').Point | null, tab: { actsFor: string, device: string | null } }} at
 * @returns {Promise<string | null>} a character's id
 */
export async function playedNext(directories, { point, tab }) {
    const { persona } = /** @type {Record<string, any>} */ (readSettingsFor(directories, await settingsContextOf(directories, { point, tab }), ['persona']));
    return typeof persona === 'string' && persona !== '' ? persona : null;
}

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
    return { origin, persona: await playedNext(chat.directories, { point: await pointOfTab(chat), tab: chat.tab }) };
}
