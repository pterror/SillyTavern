/**
 * What is linked to characters, told before they are deleted so that the user can say what goes along.
 */
import { linkedBy } from './world-info/lorebooks-at.js';

/**
 * States that can go without taking one that someone else is in: whole histories, and messages with all that follows.
 * @typedef {{ histories: bigint[], states: bigint[], count: number, atLeast: boolean, size: number }} Going
 *
 * `alone`: nobody else was ever in them. `afterOthers`: nobody else is, but they follow from states someone else was in.
 * `shared`: the histories with states others are in too, or that are followed by such.
 * @typedef {{ alone: Going, afterOthers: Going, shared: bigint[], total: number, settled: boolean }} LinkedStates
 * @typedef {{ states: LinkedStates, lorebooks: { id: bigint, name: string, others: boolean }[] }} Linked
 */

/**
 * @param {import('./library-engine.js').LibraryEngine} lib
 * @param {bigint[]} characters
 * @returns {Promise<Linked>}
 */
export async function linkedTo(lib, characters) {
    const [states, books] = await Promise.all([
        lib.store.chatQuery('linkedStates', { characters }),
        linkedBy(lib, characters).then((linked) => [...new Set(linked.flat())]),
    ]);
    const stored = books.length ? await lib.entities(books, { fields: [], lists: [] }) : [];
    const there = books.filter((_, i) => stored[i] && !stored[i].damaged && !stored[i].binned);
    return {
        states,
        lorebooks: await Promise.all(
            there.map(async (id) => ({
                id,
                name: (await lib.books.nameOf(id)) ?? '',
                others: await isUsedElsewhere(lib, id, characters),
            })),
        ),
    };
}

/**
 * @param {import('./library-engine.js').LibraryEngine} lib
 * @param {bigint} book
 * @param {bigint[]} characters
 * @returns {Promise<boolean>} whether anything but these characters names it: another character, a setting or a state
 */
async function isUsedElsewhere(lib, book, characters) {
    const [linkers, settings, states] = await Promise.all([
        lib.store.worldQuery('linkers', { book, limit: characters.length + 1 }),
        lib.store.worldQuery('choosers', { book, limit: 1 }),
        lib.store.worldQuery('chatLinks', { book, limit: 1 }),
    ]);
    return (
        linkers.ids.some((/** @type {bigint} */ id) => !characters.includes(id)) ||
        settings.choosers.length > 0 ||
        states.changes.length > 0
    );
}

/**
 * @param {Linked} linked
 * @param {number} characters how many it is about
 * @returns {import('@st/characters/protocol').Linked}
 */
export function linkedShown({ states: { alone, afterOthers, shared, total, settled }, lorebooks }, characters) {
    const group = (/** @type {Going} */ going) => ({
        states: going.count + going.histories.length,
        messages: going.count,
        atLeast: going.atLeast,
        bytes: going.size,
        moreBytes: going.states.length > 0,
    });
    return {
        alone: group(alone),
        afterOthers: group(afterOthers),
        shared: {
            histories: shared.map(String),
            states:
                characters === 1 && !alone.atLeast && !afterOthers.atLeast
                    ? Math.max(0, total - alone.count - afterOthers.count)
                    : null,
        },
        lorebooks: lorebooks.map(({ id, name, others }) => ({
            id: String(id),
            name: /** @type {any} */ (name),
            others,
        })),
        settled,
    };
}
