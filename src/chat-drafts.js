import { TYPE } from './library-codes.js';
import { cardGreetingsOf } from './first-message-state.js';
import { draftWriteOf } from './chat-engine.js';

/**
 * Engine key: a stored message, a tree's root, or a card greeting (card entity id + greeting id).
 * @typedef {import('./chat-engine.js').DraftOwner} DraftOwner
 */

/**
 * The page's form of `DraftOwner`.
 * @typedef {{ message: string } | { greeting: number, avatar: string } | { root: true }} WireDraftOwner
 */

/**
 * The draft at the chat end the response leaves the page at; `macro_values` from `draftWithMacros`.
 * @typedef {{ owner: WireDraftOwner, text: string, macro_values?: { values: Record<string, string | null>, about?: import('./endpoints/macros.js').MentionAbout } }} WireDraft
 */

/**
 * @param {import('./chat-request.js').ChatContext} chat
 * @param {string} avatar
 * @returns {Promise<boolean>} whether `avatar`'s greetings can open this chat: it is the chat's card or a group member
 */
export async function opensChat(chat, avatar) {
    if (chat.avatar !== null) return avatar === chat.avatar;
    if (chat.groupId === null) return false;
    const [group] = await chat.store.lib.groups([chat.groupId]);
    return Array.isArray(group?.members) && group.members.includes(avatar);
}

/**
 * @param {import('./chat-request.js').ChatContext} chat
 * @param {unknown} wire
 * @returns {Promise<DraftOwner | null>} null if `wire` names nothing this chat can end at
 */
export async function draftOwnerOf(chat, wire) {
    const given = /** @type {Record<string, unknown> | null} */ (wire && typeof wire === 'object' && !Array.isArray(wire) ? wire : null);
    if (given === null) return null;
    if (typeof given.message === 'string' && given.message !== '') {
        const s = await chat.store.chats.messageOf(chat.tree, given.message);
        return s ? { message: s.id } : null;
    }
    if (given.root === true) return { tree: chat.tree };
    if (Number.isInteger(given.greeting) && typeof given.avatar === 'string' && given.avatar !== '') {
        const greeting = /** @type {number} */ (given.greeting);
        if (!await opensChat(chat, given.avatar)) return null;
        const { ids, texts } = await cardGreetingsOf(chat.store, given.avatar);
        const k = ids.indexOf(greeting);
        if (k < 0 || texts[k] === '') return null;
        const [card] = await chat.store.lib.ids(TYPE.character, [given.avatar]);
        return card === null || card === undefined ? null : { tree: card, greeting };
    }
    return null;
}

/**
 * @param {import('./user-stores.js').UserStore} store
 * @param {DraftOwner} owner
 * @returns {Promise<WireDraftOwner | null>}
 */
export async function wireOwnerOf(store, owner) {
    if ('message' in owner) {
        const [id] = await store.chats.externalIds([owner.message]);
        return id ? { message: id } : null;
    }
    if (owner.greeting === undefined) return { root: true };
    const [key] = await store.lib.store.libraryKeys([owner.tree]);
    return key ? { greeting: owner.greeting, avatar: key.key } : null;
}

/**
 * Draft at the session's chat end (`ChatEngine.endOwner`).
 * @param {import('./chat-request.js').ChatContext} chat
 * @returns {Promise<WireDraft | undefined>}
 */
export async function endDraft(chat) {
    const owner = await chat.store.chats.endOwner({ tree: chat.tree, actor: chat.session.reader() });
    const wire = await wireOwnerOf(chat.store, owner);
    return wire === null ? undefined : { owner: wire, text: await chat.store.chats.draftOf(owner) };
}

/**
 * One frame per draft written by `records`, with the source `tab` and `change` so that tab reapplies only later
 * edits.
 * @param {import('./user-stores.js').UserStore} store
 * @param {Record<string, any>[]} records
 * @returns {Promise<{ type: 'draft', tree: { avatar: string } | { group: string }, owner: WireDraftOwner, text: string, tab?: string, change?: string }[]>}
 */
export async function draftFrames(store, records) {
    const frames = [];
    for (const r of records) {
        if (r.kind !== 'draftValue' && r.kind !== 'draftEdit') continue;
        /** @type {DraftOwner} */
        const owner = r.message !== undefined
            ? { message: r.message }
            : { tree: r.tree, ...(r.greeting === undefined ? {} : { greeting: r.greeting }) };
        const written = draftWriteOf(r) ?? { text: await store.chats.draftOf(owner) };
        const wire = await wireOwnerOf(store, owner);
        const treeId = 'message' in owner ? (await store.chats.stored([owner.message])).get(owner.message)?.owner : owner.tree;
        const [key] = wire === null || treeId === undefined ? [null] : await store.lib.store.libraryKeys([treeId]);
        if (wire === null || !key) continue;
        frames.push({ type: /** @type {const} */ ('draft'), tree: key.type === TYPE.group ? { group: key.key } : { avatar: key.key }, owner: wire, ...written });
    }
    return frames;
}
