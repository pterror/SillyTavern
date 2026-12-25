/**
 * What was begun in a history and isn't in its messages yet, kept with it so that it survives a reload and shows in every
 * tab: JSON objects, each under a field of one entity of the history's.
 */
import { readJson, writeJson } from './json-entities.js';
import { TYPE } from './library-codes.js';

/** @typedef {import('./library-engine.js').LibraryEngine} LibraryEngine */

/**
 * @param {LibraryEngine} lib
 * @param {bigint} tree
 * @param {string} field
 * @returns {Promise<Record<string, any>>}
 */
export const unfinishedIn = async (lib, tree, field) => await readJson(lib, TYPE.messageEdits, String(tree), field) ?? {};

/** @type {WeakMap<LibraryEngine, Map<string, Promise<unknown>>>} the last change of each, by the history and the field */
const lanes = new WeakMap();

/**
 * Runs one change at a time, as each reads all of the field and writes it back.
 * @template T
 * @param {LibraryEngine} lib
 * @param {bigint} tree
 * @param {string} field
 * @param {(now: Record<string, any>, write: (next: Record<string, any>) => Promise<void>) => Promise<T>} change
 * @returns {Promise<T>}
 */
export async function changeUnfinished(lib, tree, field, change) {
    const ofLib = lanes.get(lib) ?? new Map();
    lanes.set(lib, ofLib);
    const key = `${tree}/${field}`;
    const before = ofLib.get(key);
    const run = (async () => {
        await before?.catch(() => {});
        return change(await unfinishedIn(lib, tree, field), next => writeJson(lib, TYPE.messageEdits, String(tree), field, next));
    })();
    ofLib.set(key, run);
    try {
        return await run;
    } finally {
        if (ofLib.get(key) === run) ofLib.delete(key);
    }
}

/**
 * @param {Record<string, any>} from
 * @param {string} name
 */
export const without = (from, name) => Object.fromEntries(Object.entries(from).filter(([each]) => each !== name));
