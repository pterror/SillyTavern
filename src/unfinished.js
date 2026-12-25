/**
 * What was begun in a history and isn't in its messages yet, kept with it so that it survives a reload and shows in every
 * tab: JSON objects, each under a field of one entity of the history's.
 */
import { readJson, writeJson } from './json-entities.js';
import { TYPE } from './library-codes.js';

/** @typedef {import('./chat-request.js').ChatContext} ChatContext */

/**
 * @param {ChatContext} chat
 * @param {string} field
 * @returns {Promise<Record<string, any>>}
 */
export const unfinishedIn = async ({ store: { lib }, tree }, field) => await readJson(lib, TYPE.messageEdits, String(tree), field) ?? {};

/** @type {Map<string, Promise<unknown>>} the last change of each, by the account's folder, the history and the field */
const lanes = new Map();

/**
 * Runs one change at a time, as each reads all of the field and writes it back.
 * @template T
 * @param {ChatContext} chat
 * @param {string} field
 * @param {(now: Record<string, any>, write: (next: Record<string, any>) => Promise<void>) => Promise<T>} change
 * @returns {Promise<T>}
 */
export async function changeUnfinished(chat, field, change) {
    const key = JSON.stringify([chat.directories.root, String(chat.tree), field]);
    const before = lanes.get(key);
    const run = (async () => {
        await before?.catch(() => {});
        return change(await unfinishedIn(chat, field), next => writeJson(chat.store.lib, TYPE.messageEdits, String(chat.tree), field, next));
    })();
    lanes.set(key, run);
    try {
        return await run;
    } finally {
        if (lanes.get(key) === run) lanes.delete(key);
    }
}

/**
 * @param {Record<string, any>} from
 * @param {string} name
 */
export const without = (from, name) => Object.fromEntries(Object.entries(from).filter(([each]) => each !== name));
