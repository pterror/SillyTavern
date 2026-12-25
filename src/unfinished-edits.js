/**
 * Edits of messages that aren't finished: kept with the history, so they survive a reload and show in every tab.
 */
import { readJson, writeJson } from './json-entities.js';
import { TYPE } from './library-codes.js';

/**
 * @typedef {import('./library-engine.js').LibraryEngine} LibraryEngine
 */

/**
 * @typedef {object} Edit
 * @property {string} from the message's text when the edit began
 * @property {string} text
 */

const EDITS_FIELD = 'edits';

/**
 * @param {LibraryEngine} lib
 * @param {bigint} tree
 * @returns {Promise<Record<string, Edit>>} by message
 */
export const messageEdits = async (lib, tree) =>
    (await readJson(lib, TYPE.messageEdits, String(tree), EDITS_FIELD)) ?? {};

/** @type {WeakMap<LibraryEngine, Map<bigint, Promise<unknown>>>} the last change of each history's edits */
const lanes = new WeakMap();

/**
 * Runs one at a time per history, as each change reads all of the history's edits and writes them back.
 * @template T
 * @param {LibraryEngine} lib
 * @param {bigint} tree
 * @param {(edits: Record<string, Edit>, write: (edits: Record<string, Edit>) => Promise<void>) => Promise<T>} change
 * @returns {Promise<T>}
 */
export async function changingEdits(lib, tree, change) {
    const ofLib = lanes.get(lib) ?? new Map();
    lanes.set(lib, ofLib);
    const before = ofLib.get(tree);
    const run = (async () => {
        await before?.catch(() => {});
        return change(await messageEdits(lib, tree), (edits) =>
            writeJson(lib, TYPE.messageEdits, String(tree), EDITS_FIELD, edits),
        );
    })();
    ofLib.set(tree, run);
    try {
        return await run;
    } finally {
        if (ofLib.get(tree) === run) ofLib.delete(tree);
    }
}

/**
 * @param {LibraryEngine} lib
 * @param {bigint} from
 * @param {bigint} to
 * @param {Record<string, string>} moved messages of `from`, to what they are in `to`
 */
export async function moveEdits(lib, from, to, moved) {
    const taken = await changingEdits(lib, from, async (edits, write) => {
        const isTaken = (/** @type {[string, Edit]} */ [message]) => message in moved;
        const entries = Object.entries(edits);
        if (!entries.some(isTaken)) return [];
        await write(Object.fromEntries(entries.filter((entry) => !isTaken(entry))));
        return entries.filter(isTaken);
    });
    if (!taken.length) return;
    await changingEdits(lib, to, (edits, write) =>
        write({ ...Object.fromEntries(taken.map(([message, edit]) => [moved[message], edit])), ...edits }),
    );
}
