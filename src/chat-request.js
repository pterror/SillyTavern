import { requestStore } from './user-stores.js';
import { deviceHeaderOf, requestSession } from './request-session.js';
import { draftOwnerOf } from './chat-drafts.js';
import { baseOf } from './draft-merge.js';
import { messageWriter } from './message-writer.js';

/**
 * @typedef {object} ChatContext
 * @property {import('./user-stores.js').UserStore} store
 * @property {bigint} tree
 * @property {import('./chat-codec.js').Speaker | null} treeSpeaker
 * @property {import('./request-session.js').RequestSession} session
 * @property {string | null} device browser device id from the request
 * @property {import('./chat-engine.js').StateOp[]} [replyChanges]
 * @property {string | null} avatar null for a group chat
 * @property {string | null} groupId null for a character chat
 * @property {import('./users.js').UserDirectoryList} [directories]
 * @property {import('./pending-first-message.js').PendingFirstMessage | null} [pendingFirstMessage] page-sent opening, stored with the first message under it
 * @property {string} [openedAt] node id the opening was stored as
 * @property {({ owner: import('./chat-drafts.js').DraftOwner } & import('./chat-engine.js').DraftSave) | null} [draftSent]
 *   the draft whose text this request sends; the write that stores the message also removes that text from the draft
 * @property {(origin?: 'model' | 'person' | 'upstream') => Promise<import('./message-authorship.js').MessageWriter>} [writer]
 *   author of the messages this request writes; default 'person'
 */

/**
 * @param {any} request
 * @param {{ avatar?: unknown, group?: unknown }} owner
 * @returns {Promise<ChatContext | null>}
 */
export async function chatContext(request, { avatar, group }) {
    const store = await requestStore(request);
    const groupId = typeof group === 'string' && group !== '' ? group : null;
    const name = typeof avatar === 'string' && avatar !== '' ? avatar : null;
    if (groupId === null && name === null) return null;
    const [tree] = await store.people.trees([groupId !== null ? { group: groupId } : { avatar: /** @type {string} */ (name) }]);
    if (tree === null || tree === undefined) return null;
    const treeSpeaker = groupId !== null || name === null ? null : (await store.people.byAvatar([name])).get(name) ?? null;
    const session = await requestSession(store.chats, request, tree);
    const replyChanges = request.body?.reply_changes;
    /** @type {ChatContext} */
    const chat = { store, tree, treeSpeaker, session, device: deviceHeaderOf(request), avatar: groupId === null ? name : null, groupId, directories: request.user?.directories, ...(Array.isArray(replyChanges) ? { replyChanges } : {}) };
    chat.writer = origin => messageWriter(request, chat, origin);
    const sent = request.body?.draft_sent;
    if (sent !== undefined) {
        const owner = await draftOwnerOf(chat, sent);
        chat.draftSent = owner === null || baseOf(sent?.text, sent?.changes) === null ? null : { owner, text: sent.text, changes: sent.changes };
    }
    return chat;
}

/**
 * @param {ChatContext} chat
 */
async function rootIsCurrent(chat) {
    const { chats } = chat.store;
    if (!await chats.hasFirstMessages(chat.tree)) return true;
    const sid = await chats.sessionId(chat.session.reader().session ?? undefined);
    if (sid === null) return false;
    const where = await chats.store.chatQuery('sessionInTree', { session: sid, tree: chat.tree });
    return where !== null && where.at === null;
}

/**
 * The messages a prompt is built from. A damaged one throws a `DamagedRefusal`.
 * @param {ChatContext | null | undefined} chat
 * @param {{ nodeId?: string | null, replacesLast?: boolean }} at `replacesLast`: the prompt leaves out the last message,
 *   so that one may be damaged
 * @returns {Promise<{ chat: any[], metadata: Record<string, any>, resolvedNodeId: string | null, ambiguous?: true }>}
 */
export async function loadChatHistory(chat, { nodeId, replacesLast = false }) {
    const none = { chat: [], metadata: {}, resolvedNodeId: null };
    if (!chat) return none;
    const { chats } = chat.store;
    /** @type {string | null | undefined} */
    let at;
    if (nodeId != null) {
        if (!await chats.messageOf(chat.tree, nodeId)) return none;
        at = nodeId;
    }
    if (at === undefined && chat.pendingFirstMessage) {
        const root = await chats.load({ tree: chat.tree, at: null });
        return { chat: chat.pendingFirstMessage.messages.map(m => ({ ...m, node_id: null })), metadata: root?.metadata ?? {}, resolvedNodeId: null };
    }
    if (at === undefined && !await rootIsCurrent(chat)) return { ...none, ambiguous: true };
    const loaded = await chats.load({ tree: chat.tree, at: at ?? null, damaged: replacesLast ? 'last' : 'none' });
    if (!loaded) return none;
    return { chat: loaded.messages, metadata: loaded.metadata, resolvedNodeId: loaded.node_id };
}

/**
 * @param {{ drops?: { bookmarks: unknown[], changes: unknown[] } }} withDrops
 */
export function droppedOf(withDrops) {
    const d = withDrops.drops;
    return d && (d.bookmarks.length || d.changes.length) ? d : null;
}
