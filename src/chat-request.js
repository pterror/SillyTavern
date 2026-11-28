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
 * @property {string | null} device the browser's device id, as the request names it
 * @property {import('./chat-engine.js').StateOp[]} [replyChanges]
 * @property {string | null} avatar the character whose tree it is; null for a group's
 * @property {string | null} groupId the group whose tree it is; null for a character's
 * @property {import('./users.js').UserDirectoryList} [directories]
 * @property {import('./pending-first-message.js').PendingFirstMessage | null} [pendingFirstMessage] the opening the page sent that waits for what goes under it
 * @property {string} [openedAt] the node that opening was stored as
 * @property {({ owner: import('./chat-drafts.js').DraftOwner } & import('./chat-engine.js').DraftSave) | null} [draftSent]
 *   the draft whose text the request's action took, with the changes it was written with: the write that stores what it
 *   sent takes that text out of the draft
 * @property {(origin?: 'model' | 'person' | 'upstream') => Promise<import('./message-authorship.js').MessageWriter>} [writer] who
 *   the request's writes of messages are by: a person's by default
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
 * @param {ChatContext | null | undefined} chat
 * @param {{ nodeId?: string | null }} at
 * @returns {Promise<{ chat: any[], metadata: Record<string, any>, resolvedNodeId: string | null, ambiguous?: true }>}
 */
export async function loadChatHistory(chat, { nodeId }) {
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
    const loaded = await chats.load({ tree: chat.tree, at: at ?? null });
    if (!loaded) return none;
    return { chat: loaded.messages, metadata: loaded.metadata, resolvedNodeId: loaded.node_id };
}

/**
 * @param {import('express').Response} response
 * @param {import('./request-session.js').RequestSession} session
 */
export function setSessionHeaders(response, session) {
    const writeHead = response.writeHead;
    response.writeHead = /** @type {any} */ (function (/** @type {any[]} */ ...args) {
        if (!response.headersSent) session.setHeaders(response);
        return writeHead.apply(this, args);
    });
}

/**
 * @param {{ drops?: { bookmarks: unknown[], changes: unknown[] } }} withDrops
 */
export function droppedOf(withDrops) {
    const d = withDrops.drops;
    return d && (d.bookmarks.length || d.changes.length) ? d : null;
}
