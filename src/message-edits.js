/**
 * What pages do to unfinished edits of messages (`packages/features/chats`).
 */
import { editKey } from '@st/chats/protocol';
import { NO_MESSAGE, refusedFor } from './chat-refusals.js';
import { baseOf, mergeApart } from './draft-merge.js';
import { editMessages } from './messages-changes.js';
import { appendUnderStart, greetingShown } from './pending-first-message.js';
import { changingEdits } from './unfinished-edits.js';
import { without } from './unfinished.js';

/**
 * @typedef {import('./chat-request.js').ChatContext} ChatContext
 * @typedef {import('@st/chats/protocol').Actions} Actions
 * @typedef {import('@st/chats/protocol').Reached} Reached
 * @typedef {import('@st/chats/server').Written} Written
 */

const NO_EDIT = 'This edit was finished or dropped elsewhere.';
const DONE = Object.freeze({ outcome: { others: 0, done: true } });

/**
 * @param {ChatContext} chat
 * @param {Reached} of
 * @returns {Promise<{ message: string | null, content: Record<string, any> } | null>} `message` null: a greeting no message
 *   stands for
 */
async function shownAs(chat, of) {
    const { store: { chats }, tree } = chat;
    if ('greeting' in of) {
        const { speaker, id } = of.greeting;
        const { greeting } = await chats.openings(tree, { greeting: { card: BigInt(speaker), id } });
        if (greeting === null) return null;
        if (greeting.standin === null) {
            const content = await greetingShown(chat, of.greeting);
            return content && { message: null, content };
        }
        const [message] = await chats.externalIds([greeting.standin]);
        return shownAs(chat, { message });
    }
    const content = await chats.displayedMessage(tree, of.message);
    return content && { message: of.message, content };
}

/**
 * @param {ChatContext} chat
 * @param {Actions['messages.draftEdit']} payload
 * @returns {Promise<Written>} outcome: a `WriteOutcome` (@st/protocol/documents)
 */
export async function draftEdit(chat, { of, text, changes }) {
    const base = baseOf(text, changes);
    if (base === null) return { refused: 'The changes don’t fit the text.' };
    const shown = await shownAs(chat, of);
    if (!shown) return { refused: NO_MESSAGE };
    const key = editKey(of);
    return changingEdits(chat.store.lib, chat.tree, async (edits, write) => {
        const stored = String(shown.content.mes ?? '');
        const edit = edits[key] ?? { from: stored, text: stored };
        const merged = mergeApart(base, edit.text, text);
        if (merged === null) return { outcome: { stale: edit.text } };
        await write(merged === stored ? without(edits, key) : { ...edits, [key]: { ...edit, text: merged } });
        return { outcome: { stored: merged } };
    });
}

/**
 * Stores a greeting with another text as this history's own, in the greeting's place.
 * @param {ChatContext} chat
 * @param {Record<string, any>} greeting
 * @param {string} text
 * @returns {Promise<Written>}
 */
async function storeEdited(chat, greeting, text) {
    chat.pendingFirstMessage = { messages: [greeting], record: () => {} };
    const edited = { ...greeting, mes: text, extra: { ...greeting.extra, greeting_edited: true } };
    const stored = await appendUnderStart(chat, { contents: [], firstMessage: edited, writer: await chat.writer() });
    return stored.ok ? DONE : refusedFor(stored.reason);
}

/**
 * @param {ChatContext} chat
 * @param {Actions['messages.finishEdit']} payload
 * @returns {Promise<Written>} as `messages.edit`; where the message changed meanwhile in the same place, the edit's text
 *   wins. The edit stays unfinished if nothing was changed because other lines have the message too
 */
export function finishEdit(chat, { of, how }) {
    const key = editKey(of);
    return changingEdits(chat.store.lib, chat.tree, async (edits, write) => {
        const edit = edits[key];
        if (!edit) return { refused: NO_EDIT };
        const shown = await shownAs(chat, of);
        if (!shown) return { refused: NO_MESSAGE };
        const { message, content } = shown;
        const text = mergeApart(edit.from, String(content.mes ?? ''), edit.text) ?? edit.text;
        if (text === '' && content.mes !== '') return refusedFor('refused to blank stored text');
        const done = text === content.mes ? DONE
            : message === null ? await storeEdited(chat, content, text)
                : await editMessages(chat, { history: String(chat.tree), edits: [{ message, text }], how });
        const isMade = 'outcome' in done && /** @type {{ done: boolean }} */ (done.outcome).done;
        if (isMade) await write(without(edits, key));
        return done;
    });
}

/**
 * @param {ChatContext} chat
 * @param {Actions['messages.dropEdit']} payload
 * @returns {Promise<Written>}
 */
export function dropEdit({ store: { lib }, tree }, { of }) {
    const key = editKey(of);
    return changingEdits(lib, tree, async (edits, write) => {
        if (edits[key]) await write(without(edits, key));
        return {};
    });
}
