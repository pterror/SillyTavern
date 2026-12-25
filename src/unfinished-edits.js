/**
 * Edits of messages that aren't finished.
 */
import { changeUnfinished, unfinishedIn } from './unfinished.js';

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
 * @returns {Promise<Record<string, Edit>>} by `editKey` (@st/chats/protocol)
 */
export const messageEdits = (lib, tree) => unfinishedIn(lib, tree, EDITS_FIELD);

/**
 * Runs one at a time per history.
 * @template T
 * @param {LibraryEngine} lib
 * @param {bigint} tree
 * @param {(edits: Record<string, Edit>, write: (edits: Record<string, Edit>) => Promise<void>) => Promise<T>} change
 * @returns {Promise<T>}
 */
export const changingEdits = (lib, tree, change) => changeUnfinished(lib, tree, EDITS_FIELD, change);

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
