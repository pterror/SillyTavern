import { TYPE } from './library-codes.js';
import { countSentIn } from './message-count-service.js';
import { sentMacroValues } from './message-macros.js';
import { chatLinks } from './chat-links.js';

/**
 * @typedef {{ siblings: Record<string, any>[], before: Record<string, any>[] | null, after: Record<string, any>[] | null }} NearMessage
 *   a message's siblings and the lines under those beside it (`ChatEngine.nearSiblings`)
 */

/**
 * @typedef {object} NearAnswer what the page holds beside messages it shows, so a left or right press shows at once,
 *   with the token counts, macro values and links of the messages it carries
 * @property {(NearMessage | null)[]} near
 * @property {(Record<string, any>[] | null)[]} [lines] lines under siblings (`ChatEngine.linesUnder`)
 * @property {import('./message-macros.js').ScopeValues[]} [macro_values]
 * @property {import('./chat-links.js').ChatLinks} [links]
 */

/**
 * @param {import('./chat-request.js').ChatContext} chat
 * @param {Record<string, any>} message as the page is sent it
 * @returns {Promise<{ node_id: string } | { greeting: import('./chat-engine.js').GreetingRef } | null>} how
 *   `ChatEngine.nearSiblings` names it; null when it has no siblings to hold
 */
async function nameOfSent(chat, message) {
    if (!Number.isInteger(message?.sibling_count) || message.sibling_count < 2) return null;
    if (typeof message.node_id === 'string' && message.node_id !== '') return { node_id: message.node_id };
    const greeting = message.greeting;
    if (!Number.isInteger(greeting?.id) || typeof greeting?.avatar !== 'string') return null;
    const [card] = await chat.store.lib.ids(TYPE.character, [greeting.avatar]);
    return card === null ? null : { greeting: { card, id: greeting.id } };
}

/**
 * Shapes what the page is sent beside messages it shows: the messages' token counts, and the values of the macros they
 * draw and their links
 * @param {import('./users.js').UserDirectoryList} directories
 * @param {import('./chat-request.js').ChatContext} chat
 * @param {{ near: (NearMessage | null)[], lines?: (Record<string, any>[] | null)[], pageContext?: unknown }} p
 * @returns {Promise<NearAnswer>}
 */
export async function nearAnswer(directories, chat, { near, lines, pageContext }) {
    const sent = [
        ...near.flatMap(n => (n ? [n.siblings, n.before ?? [], n.after ?? []] : [])),
        ...(lines ?? []).map(line => line ?? []),
    ].flat();
    const messages = sent.filter(m => typeof m.node_id === 'string');
    const swipes = sent.filter(m => typeof m.node_id !== 'string');
    const last = messages.at(-1)?.node_id;
    const owner = { avatar: chat.avatar, groupId: chat.groupId };
    const [, values] = await Promise.all([
        countSentIn(directories, chat.store, owner, { messages, swipes }),
        sentMacroValues(directories, { ...owner, chat, at: typeof last === 'string' ? last : null, pageContext }, { messages, swipes }),
    ]);
    const links = await chatLinks(directories, chat, messages);
    return { near, ...(lines ? { lines } : {}), ...(values ? { macro_values: values } : {}), ...(links ? { links } : {}) };
}

/**
 * What the page holds beside a line it is sent: for each of its messages with siblings, its siblings and the lines
 * under those beside it
 * @param {import('./users.js').UserDirectoryList} directories
 * @param {import('./chat-request.js').ChatContext} chat
 * @param {Record<string, any>[]} messages the line's, as the page is sent them; an opening no stored opening holds
 *   with its `greeting`
 * @param {unknown} [pageContext] what the page knows that macros read
 * @returns {Promise<NearAnswer>}
 */
export async function besideLine(directories, chat, messages, pageContext) {
    const names = (await Promise.all(messages.map(m => nameOfSent(chat, m)))).filter(n => n !== null);
    const named = [...new Map(names.map(n => [JSON.stringify(n, (_, v) => (typeof v === 'bigint' ? String(v) : v)), n])).values()];
    const near = named.length ? await chat.store.chats.nearSiblings({ tree: chat.tree, of: named, actor: chat.session.reader() }) : [];
    return nearAnswer(directories, chat, { near, pageContext });
}
