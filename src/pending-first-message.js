import { ChatEngine, storedForm } from './chat-engine.js';
import { authoredContent, authorshipRecordOf } from './message-authorship.js';
import { idIn } from './settings-reads.js';

/** @type {import('./message-authorship.js').MessageWriter} a message whose authorship `authoredContent` already wrote */
const AS_AUTHORED = { origin: 'upstream' };

/**
 * A greeting shown at the start of a chat, which nothing has been written under yet.
 * @typedef {object} PendingFirstMessage
 * @property {Record<string, any>[]} messages the greeting
 * @property {(stored: import('./stored-messages.js').StoredMessage) => void} record told of the node it is stored as
 */

/**
 * @param {import('./chat-request.js').ChatContext} chat
 * @param {unknown} given `{ speaker, id }`: whose greeting is shown, and which
 * @returns {Promise<Record<string, any> | null>} as a message; null if nobody at the start has it
 */
export async function greetingShown({ store: { chats }, tree, writer }, given) {
    const { speaker, id } = /** @type {Record<string, unknown>} */ (given && typeof given === 'object' ? given : {});
    const card = idIn(speaker);
    if (card === null || !Number.isInteger(id)) return null;
    const greeting = { card, id: /** @type {number} */ (id) };
    const greetings = await chats.cardGreetings(tree);
    const k = ChatEngine.greetingAt(greetings, greeting);
    if (k < 0) return null;
    return authoredContent(null, { ...storedForm(greetings.greetings[k]), extra: { greeting_id: greeting.id } }, await writer());
}

/**
 * Stores messages at the start of a chat, under the greeting shown there.
 * @param {import('./chat-request.js').ChatContext} chat
 * @param {object} p
 * @param {Record<string, any>[]} p.contents
 * @param {(string | null)[]} [p.sendKeys]
 * @param {(import('./chat-engine.js').StateOp[] | null | undefined)[]} [p.changes]
 * @param {Record<string, any> | null} [p.firstMessage] stored in place of the greeting, which it continues
 * @param {import('./chat-engine.js').StateOp[] | null} [p.firstChanges] what `firstMessage` changes
 * @param {import('./message-authorship.js').MessageWriter | null} [p.writer] author of `contents` and of what
 *   `firstMessage` adds
 * @param {string[]} [p.passesOver] as for `ChatEngine.appendMessages`
 * @returns {Promise<{ ok: boolean, reason?: string, node_ids: string[] }>} node ids of `contents`
 */
export async function appendUnderStart(chat, { contents, sendKeys = [], changes = [], firstMessage: continued = null, firstChanges = null, writer = null, passesOver = [] }) {
    const { store, tree, session } = chat;
    const pending = chat.pendingFirstMessage;
    const greetings = pending?.messages ?? [];
    const first = continued ? [await authoredContent(greetings[0] ?? null, storedForm(continued), writer)] : greetings;
    const made = await store.chats.appendMessages({
        tree, after: null,
        contents: [...first, ...contents],
        sendKeys: [...first.map(() => null), ...contents.map((_, i) => sendKeys[i] ?? null)],
        changes: [...first.map(() => (continued ? firstChanges : null)), ...contents.map((_, i) => changes[i] ?? null)],
        actor: session.actor(),
        draftSent: chat.draftSent ?? null,
        writers: [...first.map(() => AS_AUTHORED), ...contents.map(() => writer)],
        passesOver,
    });
    if (!made.ok || !first.length) return made;
    chat.pendingFirstMessage = null;
    chat.openedAt = made.node_ids[0];
    pending?.record({ ref: 'greeting', node_id: chat.openedAt, ...await authorshipRecordOf(chat, chat.openedAt) });
    return { ...made, node_ids: made.node_ids.slice(first.length) };
}
