import { draftOwnerOf } from './chat-drafts.js';
import { baseOf } from './draft-merge.js';
import { TYPE } from './library-codes.js';
import { messageWriter, pointOfTab } from './message-writer.js';
import { presentIds } from './present.js';
import { RequestSession, deviceHeaderOf, requestSession, sessionHeaderOf } from './request-session.js';
import { idIn, settingsContextOf } from './settings-reads.js';
import { requestStore, userStore } from './user-stores.js';

/**
 * A history as one request sees it.
 * @typedef {object} ChatContext
 * @property {import('./user-stores.js').UserStore} store
 * @property {bigint} tree the history
 * @property {import('./request-session.js').RequestSession} session
 * @property {{ actsFor: string, device: string | null }} tab whose settings apply
 * @property {import('./chat-engine.js').StateOp[]} [replyChanges]
 * @property {import('./users.js').UserDirectoryList} directories
 * @property {import('./pending-first-message.js').PendingFirstMessage | null} [pendingFirstMessage] greeting shown at
 *   the start, stored with the first message under it
 * @property {string} [openedAt] node id the greeting was stored as
 * @property {({ owner: import('./chat-drafts.js').DraftOwner } & import('./chat-engine.js').DraftSave) | null} [draftSent]
 *   the draft whose text this request sends; the write that stores the message also removes that text from the draft
 * @property {(origin?: 'model' | 'person' | 'upstream') => Promise<import('./message-authorship.js').MessageWriter>} writer
 *   author of the messages this request writes; default 'person'
 */

/**
 * @param {import('./user-stores.js').UserStore} store
 * @param {unknown} history id as a page gives it
 * @returns {Promise<bigint | null>} null if there is none, or it is in the recycle bin
 */
export async function historyIn(store, history) {
    const id = idIn(history);
    const [entity] = id === null ? [] : await store.lib.entities([id], { fields: [], lists: [] });
    return entity && entity.type === TYPE.history && !entity.binned ? id : null;
}

/**
 * @param {any} request
 * @param {unknown} history
 * @returns {Promise<ChatContext | null>} null without such a history
 */
export async function chatContext(request, history) {
    const store = await requestStore(request);
    const tree = await historyIn(store, history);
    if (tree === null) return null;
    const session = await requestSession(store.chats, request, tree);
    const replyChanges = request.body?.reply_changes;
    /** @type {ChatContext} */
    const chat = {
        store, tree, session, directories: request.user.directories,
        tab: { actsFor: sessionHeaderOf(request) ?? 'none', device: deviceHeaderOf(request) },
        ...(Array.isArray(replyChanges) ? { replyChanges } : {}),
        writer: origin => messageWriter(chat, origin),
    };
    const sent = request.body?.draft_sent;
    if (sent !== undefined) {
        const owner = await draftOwnerOf(chat, sent);
        chat.draftSent = owner === null || baseOf(sent?.text, sent?.changes) === null ? null : { owner, text: sent.text, changes: sent.changes };
    }
    return chat;
}

/**
 * A history as the tab sees it whose chat a view or action is about.
 * @param {import('@st/server-ui').ViewContext} context
 * @param {unknown} [history] default: the one the tab is in
 * @returns {Promise<ChatContext | null>} null without such a history
 */
export async function tabChat({ user, actsFor, device, chat: shown }, history = shown?.tree) {
    const directories = /** @type {import('./users.js').UserDirectoryList} */ (/** @type {any} */ (user.directories));
    const store = await userStore(directories, user.handle);
    const tree = await historyIn(store, history);
    if (tree === null) return null;
    /** @type {ChatContext} */
    const chat = {
        store, tree, directories, tab: { actsFor, device },
        session: new RequestSession(actsFor, user.handle, await store.chats.resolveSession({ tree, user: user.handle, header: actsFor })),
        writer: origin => messageWriter(chat, origin),
    };
    return chat;
}

/** @param {ChatContext} chat */
async function isAtStart({ store: { chats }, tree, session }) {
    if (!await chats.hasFirstMessages(tree)) return true;
    const { session: key } = session.reader();
    const at = key ? await chats.pointer(key) : null;
    return at !== null && at.tree === tree && at.at === null;
}

/**
 * The point whose state applies to a reply.
 * @param {ChatContext} chat
 * @param {{ nodeId?: string | null, replacesLast?: boolean }} at as for `loadChatHistory`
 * @returns {Promise<import('./held.js').Point>} the start where `nodeId` names no message
 */
export async function pointOfReply({ store: { chats }, tree }, { nodeId, replacesLast = false }) {
    const message = nodeId == null ? null : await chats.messageOf(tree, nodeId);
    return { tree, at: (replacesLast ? message?.parent : message?.id) ?? null };
}

/**
 * What a prompt is built from. A damaged message throws a `DamagedRefusal`.
 * @param {ChatContext | null | undefined} chat
 * @param {{ nodeId?: string | null, replacesLast?: boolean }} at `replacesLast`: the reply takes the place of the last
 *   message, so that one may be damaged, and what it changed doesn't apply
 * @returns {Promise<{ chat: any[], metadata: Record<string, any>, point: import('./held.js').Point | null, resolvedNodeId: string | null, ambiguous?: true }>}
 *   `metadata`: what the point holds, by key
 */
export async function loadChatHistory(chat, { nodeId, replacesLast = false }) {
    const none = { chat: [], metadata: {}, point: null, resolvedNodeId: null };
    if (!chat) return none;
    const { store: { chats }, tree } = chat;
    if (nodeId == null) {
        if (!chat.pendingFirstMessage && !await isAtStart(chat)) return { ...none, ambiguous: true };
        const messages = chat.pendingFirstMessage?.messages.map(message => ({ ...message, node_id: null })) ?? [];
        return { chat: messages, metadata: await chats.held(tree, null), point: { tree, at: null }, resolvedNodeId: null };
    }
    const loaded = await chats.load({ tree, at: nodeId, damaged: replacesLast ? 'last' : 'none' });
    if (!loaded) return none;
    const point = await pointOfReply(chat, { nodeId, replacesLast });
    return { chat: loaded.messages, metadata: replacesLast ? await chats.held(tree, point.at) : loaded.metadata, point, resolvedNodeId: loaded.node_id };
}

/**
 * The settings of a chat where nobody is about to speak: those of the only person present, too.
 * @param {ChatContext} chat
 * @param {import('./held.js').Point} [point] default: where the tab is
 * @returns {Promise<import('./settings-reads.js').SettingsContext>}
 */
export async function chatSettings(chat, point) {
    const at = point ?? await pointOfTab(chat);
    const present = await presentIds(chat.store.lib.store, at);
    return settingsContextOf(chat.directories, { character: present.length === 1 ? present[0].id : null, point: at, tab: chat.tab });
}
