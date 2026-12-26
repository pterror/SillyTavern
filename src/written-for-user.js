/**
 * The user's next message as the model wrote it for them.
 */
import { draftOwnerOf } from './chat-drafts.js';
import { chatContext } from './chat-request.js';

/**
 * Puts the text with what is typed at the end the tab is at, or, if the tab has gone to another history, where it was
 * asked for.
 * @param {{ get(name: string): string | undefined, user: any, body: Record<string, any> }} asked `ReplyAsked`
 * @param {string} text
 * @returns {Promise<boolean>} false if that place is gone
 */
export async function putWithTyped(asked, text) {
    const { history, node_id: at, greeting } = asked.body;
    const chat = await chatContext(/** @type {any} */ (asked), history);
    if (!chat) return false;
    const { store: { chats }, tree } = chat;
    const actor = chat.session.actor();
    const isHere = (await chats.pointer(/** @type {string} */ (actor.session)))?.tree === tree;
    const owner = isHere
        ? await chats.endOwner({ tree, actor })
        : await draftOwnerOf(chat, at ? { message: at } : greeting ? { greeting } : { root: true });
    if (!owner) return false;
    const typed = await chats.draftOf(owner);
    const insert = typed === '' || /\s$/.test(typed) ? text : ` ${text}`;
    const save = { text: typed + insert, changes: [{ from: typed.length, to: typed.length, insert, deleted: '' }] };
    return await chats.saveDraft({ tree, owner, save, actor }) !== null;
}
