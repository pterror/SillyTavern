/**
 * Edits of messages that aren't finished: kept with the history, so they survive a reload and show in every tab.
 */
import { NO_MESSAGE } from './chat-refusals.js';
import { baseOf, mergeApart } from './draft-merge.js';
import { readJson, writeJson } from './json-entities.js';
import { TYPE } from './library-codes.js';
import { editMessages } from './messages-changes.js';

/**
 * @typedef {import('./chat-request.js').ChatContext} ChatContext
 * @typedef {import('@st/chats/protocol').Actions} Actions
 * @typedef {import('@st/chats/server').Written} Written
 */

/**
 * @typedef {object} Edit
 * @property {string} from the message's text when the edit began
 * @property {string} text
 */

const EDITS_FIELD = 'edits';
const NO_EDIT = 'This edit was finished or dropped elsewhere.';

/**
 * @param {ChatContext} chat
 * @returns {Promise<Record<string, Edit>>} by message
 */
export const messageEdits = async ({ store: { lib }, tree }) => await readJson(lib, TYPE.messageEdits, String(tree), EDITS_FIELD) ?? {};

/** @type {Map<string, Promise<unknown>>} the last change of each history's edits, by the account's folder and the history */
const lanes = new Map();

/**
 * Runs one at a time per history, as each change reads all of the history's edits and writes them back.
 * @template T
 * @param {ChatContext} chat
 * @param {(edits: Record<string, Edit>, write: (edits: Record<string, Edit>) => Promise<void>) => Promise<T>} change
 * @returns {Promise<T>}
 */
async function changing(chat, change) {
    const key = JSON.stringify([chat.directories.root, String(chat.tree)]);
    const before = lanes.get(key);
    const run = (async () => {
        await before?.catch(() => {});
        return change(await messageEdits(chat), edits => writeJson(chat.store.lib, TYPE.messageEdits, String(chat.tree), EDITS_FIELD, edits));
    })();
    lanes.set(key, run);
    try {
        return await run;
    } finally {
        if (lanes.get(key) === run) lanes.delete(key);
    }
}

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
export async function draftEdit(chat, { message, text, changes }) {
    const base = baseOf(text, changes);
    if (base === null) return { refused: 'The changes don’t fit the text.' };
    const shown = await chat.store.chats.displayedMessage(chat.tree, message);
    if (!shown) return { refused: NO_MESSAGE };
    return changing(chat, async (edits, write) => {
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
 * @returns {Promise<Written>} as `messages.edit`; where the message changed meanwhile in the same place, the edit's text wins
 */
export function finishEdit(chat, { message }) {
    return changing(chat, async (edits, write) => {
        const edit = edits[message];
        if (!edit) return { refused: NO_EDIT };
        const shown = await chat.store.chats.displayedMessage(chat.tree, message);
        if (!shown) return { refused: NO_MESSAGE };
        const text = mergeApart(edit.from, String(shown.mes ?? ''), edit.text) ?? edit.text;
        const done = text === shown.mes ? {} : await editMessages(chat, { history: String(chat.tree), edits: [{ message, text }], finished: true });
        if (!('refused' in done)) await write(without(edits, message));
        return done;
    });
}

/**
 * @param {ChatContext} chat
 * @param {Actions['messages.dropEdit']} payload
 * @returns {Promise<Written>}
 */
export function dropEdit(chat, { message }) {
    return changing(chat, async (edits, write) => {
        if (edits[message]) await write(without(edits, message));
        return {};
    });
}
