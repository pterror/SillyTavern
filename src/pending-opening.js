import { storedForm } from './chat-engine.js';
import { openingState } from './opening-state.js';
import { authoredContent, authorshipRecordOf } from './message-authorship.js';

/** @type {import('./message-authorship.js').MessageWriter} a message whose authorship `authoredContent` already wrote */
const AS_AUTHORED = { origin: 'upstream' };

/**
 * @typedef {object} PendingOpening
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
 * @param {Record<string, any> | null} [p.opening] the opening's content in place of the one sent
 * @param {import('./message-authorship.js').MessageWriter | null} [p.writer] who the contents' texts are by; the
 *   opening's are a person's, and what a replaced opening adds to the one sent is this writer's
 * @returns {Promise<{ ok: boolean, reason?: string, node_ids: string[] }>} the ids of the contents, the opening's left out
 */
export async function appendUnderStart(chat, { contents, sendKeys = [], changes = [], regenerated = false, opening: replaced = null, writer = null }) {
    const { store, tree, treeSpeaker, session } = chat;
    const pending = chat.opening;
    const draftSent = chat.draftSent ?? null;
    if (!pending) {
        return store.chats.appendMessages({ tree, treeSpeaker, after: null, contents, sendKeys, changes, regenerated, actor: session.actor(), draftSent, writer });
    }
    const person = chat.writer?.() ?? null;
    const continued = replaced
        ? await authoredContent(await authoredContent(null, /** @type {Record<string, any>} */ (pending.messages.at(-1)), person), storedForm(replaced), writer)
        : null;
    const openingContents = continued ? [...pending.messages.slice(0, -1), continued] : pending.messages;
    const state = await store.chats.stateMap(tree, null);
    const openingChanges = openingContents.map((_, i) => (i === openingContents.length - 1 ? [...metadataOps(pending.metadata ?? null, state), ...variableOps(pending.variables, state)] : null));
    const made = await store.chats.appendMessages({
        tree, treeSpeaker, after: null,
        contents: [...openingContents, ...contents],
        sendKeys: [...openingContents.map(() => null), ...contents.map((_, i) => sendKeys[i] ?? null)],
        changes: [...openingChanges, ...contents.map((_, i) => changes[i] ?? null)],
        regenerated,
        actor: session.actor(),
        draftSent,
        writers: [...openingContents.map((_, i) => (continued && i === openingContents.length - 1 ? AS_AUTHORED : person)), ...contents.map(() => writer)],
    });
    if (!made.ok) return made;
    chat.opening = null;
    const openingIds = made.node_ids.slice(0, openingContents.length);
    chat.openedAt = openingIds[openingIds.length - 1];
    for (const [i, id] of openingIds.entries()) pending.record({ ref: pending.refs[i], node_id: id, ...await authorshipRecordOf(chat, id) });
    if (pending.variables) pending.record({ ref: 'macro-variables', node_id: openingIds[openingIds.length - 1], variables: pending.variables });
    if (pending.metadata) pending.record({ ref: pending.metadata.ref, node_id: openingIds[openingIds.length - 1], integrity: session.actor().session });
    const owner = chat.groupId === null ? { avatar: chat.avatar } : { groupId: chat.groupId };
    const p = { store, tree, actor: session.reader(), owner };
    const openings = chat.directories ? await (await import('./message-count-service.js')).countedOpeningState(chat.directories, p) : await openingState(p);
    pending.record({ ref: 'openings', node_id: '', ...(chat.groupId === null ? { avatar: chat.avatar } : { group_id: chat.groupId }), openings });
    return { ...made, node_ids: made.node_ids.slice(openingContents.length) };
}
