import { pageContextOf, readPageMacroContext } from './macro-context.js';
import { readSettingsFor, settingsContextOf } from './settings-reads.js';

/**
 * Who a request's write of a chat's messages is by (`message-authorship.js`): a person's records the persona the chat is
 * with, as the page says it (`page_macro_context`)
 * @param {import('express').Request} request
 * @param {import('./chat-request.js').ChatContext} chat
 * @param {'model' | 'person' | 'upstream'} [origin]
 * @returns {Promise<import('./message-authorship.js').MessageWriter>}
 */
export async function messageWriter(request, chat, origin = 'person') {
    const directories = request.user.directories;
    const { user_avatar: avatar } = /** @type {Record<string, any>} */ (readSettingsFor(directories, await settingsContextOf(directories, { avatar: chat.avatar, groupId: chat.groupId, chat }), ['user_avatar']));
    const persona = readPageMacroContext(pageContextOf(request)).persona ?? (typeof avatar === 'string' && avatar !== '' ? avatar : null);
    return { origin, persona };
}
