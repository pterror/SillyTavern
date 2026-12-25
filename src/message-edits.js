/**
 * What pages do to unfinished edits of messages (`packages/features/chats`).
 */
import { NO_MESSAGE } from './chat-refusals.js';
import { baseOf, mergeApart } from './draft-merge.js';
import { editMessages } from './messages-changes.js';
import { changingEdits } from './unfinished-edits.js';

/**
 * @typedef {import('./chat-request.js').ChatContext} ChatContext
 * @typedef {import('./unfinished-edits.js').Edit} Edit
 * @typedef {import('@st/chats/protocol').Actions} Actions
 * @typedef {import('@st/chats/server').Written} Written
 */

const NO_EDIT = 'This edit was finished or dropped elsewhere.';

/**
 * @param {Record<string, Edit>} edits
 * @param {string} message
 */
const without = (edits, message) => Object.fromEntries(Object.entries(edits).filter(([id]) => id !== message));

/**
 * @param {ChatContext} chat
 * @param {Actions['messages.draftEdit']} payload
 * @returns {Promise<Written>} outcome: a `WriteOutcome` (@st/protocol/documents)
 */
export async function draftEdit({ store: { lib, chats }, tree }, { message, text, changes }) {
    const base = baseOf(text, changes);
    if (base === null) return { refused: 'The changes don’t fit the text.' };
    const shown = await chats.displayedMessage(tree, message);
    if (!shown) return { refused: NO_MESSAGE };
    return changingEdits(lib, tree, async (edits, write) => {
        const edit = edits[message] ?? { from: String(shown.mes ?? ''), text: String(shown.mes ?? '') };
        const merged = mergeApart(base, edit.text, text);
        if (merged === null) return { outcome: { stale: edit.text } };
        await write({ ...edits, [message]: { ...edit, text: merged } });
        return { outcome: { stored: merged } };
    });
}

/**
 * @param {ChatContext} chat
 * @param {Actions['messages.finishEdit']} payload
 * @returns {Promise<Written>} as `messages.edit`; where the message changed meanwhile in the same place, the edit's text
 *   wins. The edit stays unfinished if nothing was changed because other lines have the message too
 */
export function finishEdit(chat, { message, how }) {
    const {
        store: { lib, chats },
        tree,
    } = chat;
    return changingEdits(lib, tree, async (edits, write) => {
        const edit = edits[message];
        if (!edit) return { refused: NO_EDIT };
        const shown = await chats.displayedMessage(tree, message);
        if (!shown) return { refused: NO_MESSAGE };
        const text = mergeApart(edit.from, String(shown.mes ?? ''), edit.text) ?? edit.text;
        const done =
            text === shown.mes
                ? { outcome: { others: 0, done: true } }
                : await editMessages(chat, { history: String(tree), edits: [{ message, text }], how });
        const isMade = 'outcome' in done && /** @type {{ done: boolean }} */ (done.outcome).done;
        if (isMade) await write(without(edits, message));
        return done;
    });
}

/**
 * @param {ChatContext} chat
 * @param {Actions['messages.dropEdit']} payload
 * @returns {Promise<Written>}
 */
export function dropEdit({ store: { lib }, tree }, { message }) {
    return changingEdits(lib, tree, async (edits, write) => {
        if (edits[message]) await write(without(edits, message));
        return {};
    });
}
