import { pageContextOf, readPageMacroContext } from './macro-context.js';
import { substituteParams } from './macro-substitution.js';
import { messageScopeOf } from './message-scope.js';
import { readSettingsFor, settingsContextOf } from './settings-reads.js';

/**
 * Who a request's write of a chat's messages is by (`message-authorship.js`): a person's records the persona the chat is
 * with, as the page says it (`page_macro_context`), and chooses the values of the varying macros it adds, in the message's scope at the chat's end, with what the
 * page knows (`page_macro_context`)
 * @param {import('express').Request} request
 * @param {import('./chat-request.js').ChatContext} chat
 * @param {'model' | 'person' | 'upstream'} [origin]
 * @returns {Promise<import('./message-authorship.js').MessageWriter>}
 */
export async function messageWriter(request, chat, origin = 'person') {
    const directories = request.user.directories;
    const { user_avatar: avatar } = /** @type {Record<string, any>} */ (readSettingsFor(directories, await settingsContextOf(directories, { avatar: chat.avatar, groupId: chat.groupId, chat }), ['user_avatar']));
    const persona = readPageMacroContext(pageContextOf(request)).persona ?? (typeof avatar === 'string' && avatar !== '' ? avatar : null);
    return {
        origin,
        persona,
        async fix(sources, message) {
            const { macroContextOf } = await import('./endpoints/macros.js');
            const scope = messageScopeOf({ ...message, persona: message.persona ?? persona });
            const context = await macroContextOf(directories, {
                avatar: chat.avatar, groupId: chat.groupId, chat, name2: scope.speaker, persona: scope.persona, pageContext: pageContextOf(request),
            });
            return sources.map((source) => {
                try {
                    return substituteParams(source, context);
                } catch (error) {
                    console.warn('A macro\'s value could not be chosen:', error);
                    return null;
                }
            });
        },
    };
}
