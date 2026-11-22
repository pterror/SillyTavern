import { storedForm } from './chat-engine.js';
import { firstMessageState } from './first-message-state.js';
import { authoredContent, authorshipRecordOf } from './message-authorship.js';

/** @type {import('./message-authorship.js').MessageWriter} a message whose authorship `authoredContent` already wrote */
const AS_AUTHORED = { origin: 'upstream' };

/**
 * @typedef {object} PendingFirstMessage
 * @property {string[]} refs
 * @property {Record<string, any>[]} messages
 * @property {{ set?: Record<string, unknown>, unset?: string[] } | null} variables the chat variables the prompt's macros changed, stored on the opening
 * @property {{ ref: string, set?: Record<string, unknown>, unset?: string[], variables?: { set?: Record<string, unknown>, unset?: string[] } } | null} [metadata] the page's chat metadata for the opening
 * @property {(stored: Record<string, unknown>) => void} record
 */

/**
 * @param {{ set?: Record<string, unknown>, unset?: string[] } | null} variables
 * @param {Map<string, string>} state
 * @returns {import('./chat-engine.js').StateOp[]}
 */
function variableOps(variables, state) {
    if (!variables) return [];
    const set = Object.entries(variables.set ?? {}).filter(([, v]) => v !== undefined);
    const ops = set.map(([key, value]) => ({ key, variable: true, value }));
    for (const key of variables.unset ?? []) ops.push({ key, variable: true, value: undefined });
    if (set.length > 0 && !state.has('k\u0000variables')) ops.unshift({ key: 'variables', value: {} });
    return ops;
}

/**
 * @param {{ set?: Record<string, unknown>, unset?: string[], variables?: { set?: Record<string, unknown>, unset?: string[] } } | null} metadata
 * @param {Map<string, string>} state
 * @returns {import('./chat-engine.js').StateOp[]}
 */
function metadataOps(metadata, state) {
    if (!metadata) return [];
    const ops = Object.entries(metadata.set ?? {}).filter(([, v]) => v !== undefined).map(([key, value]) => ({ key, value }));
    for (const key of metadata.unset ?? []) ops.push({ key, value: undefined });
    return [...ops, ...variableOps(metadata.variables ?? null, state)];
}

/**
 * @param {import('./chat-request.js').ChatContext} chat
 * @param {object} p
 * @param {Record<string, any>[]} p.contents
 * @param {(string | null)[]} [p.sendKeys]
 * @param {(import('./chat-engine.js').StateOp[] | null | undefined)[]} [p.changes]
 * @param {boolean} [p.regenerated]
 * @param {Record<string, any> | null} [p.firstMessage] the opening's content in place of the one sent
 * @param {import('./message-authorship.js').MessageWriter | null} [p.writer] who the contents' texts are by; the
 *   opening's are a person's, and what a replaced opening adds to the one sent is this writer's
 * @returns {Promise<{ ok: boolean, reason?: string, node_ids: string[] }>} the ids of the contents, the opening's left out
 */
export async function appendUnderStart(chat, { contents, sendKeys = [], changes = [], regenerated = false, firstMessage: replaced = null, writer = null }) {
    const { store, tree, treeSpeaker, session } = chat;
    const pending = chat.pendingFirstMessage;
    const draftSent = chat.draftSent ?? null;
    if (!pending) {
        return store.chats.appendMessages({ tree, treeSpeaker, after: null, contents, sendKeys, changes, regenerated, actor: session.actor(), draftSent, writer });
    }
    const person = chat.writer?.() ?? null;
    const continued = replaced
        ? await authoredContent(await authoredContent(null, /** @type {Record<string, any>} */ (pending.messages.at(-1)), person), storedForm(replaced), writer)
        : null;
    const firstMessageContents = continued ? [...pending.messages.slice(0, -1), continued] : pending.messages;
    const state = await store.chats.stateMap(tree, null);
    const firstMessageChanges = firstMessageContents.map((_, i) => (i === firstMessageContents.length - 1 ? [...metadataOps(pending.metadata ?? null, state), ...variableOps(pending.variables, state)] : null));
    const made = await store.chats.appendMessages({
        tree, treeSpeaker, after: null,
        contents: [...firstMessageContents, ...contents],
        sendKeys: [...firstMessageContents.map(() => null), ...contents.map((_, i) => sendKeys[i] ?? null)],
        changes: [...firstMessageChanges, ...contents.map((_, i) => changes[i] ?? null)],
        regenerated,
        actor: session.actor(),
        draftSent,
        writers: [...firstMessageContents.map((_, i) => (continued && i === firstMessageContents.length - 1 ? AS_AUTHORED : person)), ...contents.map(() => writer)],
    });
    if (!made.ok) return made;
    chat.pendingFirstMessage = null;
    const firstMessageIds = made.node_ids.slice(0, firstMessageContents.length);
    chat.openedAt = firstMessageIds[firstMessageIds.length - 1];
    for (const [i, id] of firstMessageIds.entries()) pending.record({ ref: pending.refs[i], node_id: id, ...await authorshipRecordOf(chat, id) });
    if (pending.variables) pending.record({ ref: 'macro-variables', node_id: firstMessageIds[firstMessageIds.length - 1], variables: pending.variables });
    if (pending.metadata) pending.record({ ref: pending.metadata.ref, node_id: firstMessageIds[firstMessageIds.length - 1], integrity: session.actor().session });
    const owner = chat.groupId === null ? { avatar: chat.avatar } : { groupId: chat.groupId };
    const p = { store, tree, actor: session.reader(), owner };
    const first_message_state = chat.directories ? await (await import('./message-count-service.js')).countedFirstMessageState(chat.directories, p) : await firstMessageState(p);
    pending.record({ ref: 'first-message-state', node_id: '', ...(chat.groupId === null ? { avatar: chat.avatar } : { group_id: chat.groupId }), first_message_state });
    return { ...made, node_ids: made.node_ids.slice(firstMessageContents.length) };
}
