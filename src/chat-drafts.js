import { ChatEngine, greetingGroup } from './chat-engine.js';
import { idIn } from './settings-reads.js';

/** @typedef {import('./chat-engine.js').DraftOwner} DraftOwner */

/**
 * A greeting of a character present at a history's start.
 * @typedef {{ speaker: string, id: number }} WireGreeting
 */

/**
 * The page's form of `DraftOwner`.
 * @typedef {{ message: string } | { greeting: WireGreeting } | { root: true }} WireDraftOwner
 */

/**
 * The draft at the chat end the response leaves the page at; `macro_values` from `draftWithMacros`.
 * @typedef {{ owner: WireDraftOwner, text: string, macro_values?: { values: Record<string, string | null>, about?: import('./endpoints/macros.js').MentionAbout } }} WireDraft
 */

/**
 * @param {bigint} group a `greetingGroup`
 * @returns {WireGreeting}
 */
const greetingOfGroup = group => ({ speaker: String(group >> 32n), id: Number(group & 0xFFFFFFFFn) - 1 });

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
    const { speaker, id } = /** @type {Partial<WireGreeting>} */ (given.greeting ?? {});
    const card = idIn(speaker);
    if (card === null || typeof id !== 'number' || !Number.isInteger(id)) return null;
    const isOffered = ChatEngine.greetingAt(await chat.store.chats.cardGreetings(chat.tree), { card, id }) >= 0;
    return isOffered ? { tree: chat.tree, group: greetingGroup(card, id) } : null;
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
    return owner.group ? { greeting: greetingOfGroup(owner.group) } : { root: true };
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
