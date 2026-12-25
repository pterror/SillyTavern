import { entryObject } from '../world-info-engine.js';
import { parseDecorators } from './decorators.js';

const PAGE = 500;

export const world_info_insertion_strategy = {
    evenly: 'evenly',
    character_first: 'character_first',
    global_first: 'global_first',
};

/**
 * An entry as matching reads it: its keys and conditions, without its text (`candidateTexts`).
 * @typedef {import('./activation.js').WIEntry & { place: string, book: string, order?: number }} Candidate `id` is the
 *   entry's own, `place` that of its place in `book`
 */

const byOrder = (/** @type {Candidate} */ a, /** @type {Candidate} */ b) => Number(b.order) - Number(a.order);

/**
 * The entries of some lorebooks, one that is in several of them only once.
 * @param {any} store the engine's
 * @param {bigint[]} books
 * @param {Set<bigint>} seen ids of entries that are candidates already
 * @returns {Promise<Candidate[]>} highest order first
 */
async function entriesOf(store, books, seen) {
    /** @type {Candidate[]} */
    const found = [];
    for (const book of books) {
        let after;
        for (let more = true; more;) {
            const page = await store.worldQuery('matching', { book, ...(after ? { after } : {}), limit: PAGE });
            for (const row of page.entries) {
                if (seen.has(row.entry)) continue;
                seen.add(row.entry);
                found.push(/** @type {Candidate} */ ({
                    ...entryObject(row), id: String(row.entry), place: String(row.place), book: String(book), decorators: parseDecorators(row.decorators ?? '')[0],
                }));
            }
            const last = page.entries.at(-1);
            more = page.more;
            if (last) after = { position: last.position, place: last.place };
        }
    }
    return found.sort(byOrder);
}

/**
 * The entries that may come up at a point, in the order they are considered.
 * @param {import('../library-engine.js').LibraryEngine} lib
 * @param {import('./lorebooks-at.js').Lorebooks} lorebooks
 * @param {string} [strategy] one of `world_info_insertion_strategy`: whether the entries of those present or the selected
 *   ones come first
 * @returns {Promise<Candidate[]>}
 */
export async function resolveWorldInfoCandidates(lib, lorebooks, strategy = world_info_insertion_strategy.character_first) {
    /** @type {Set<bigint>} */
    const seen = new Set();
    const selected = await entriesOf(lib.store, lorebooks.selected, seen);
    const held = await entriesOf(lib.store, lorebooks.held, seen);
    const played = await entriesOf(lib.store, lorebooks.played, seen);
    const present = await entriesOf(lib.store, lorebooks.present, seen);
    const rest = strategy === world_info_insertion_strategy.character_first ? [...present, ...selected]
        : strategy === world_info_insertion_strategy.global_first ? [...selected, ...present]
            : [...selected, ...present].sort(byOrder);
    return [...held, ...played, ...rest];
}

/**
 * Reads what `activateWorldInfoEntries` asks for: the texts of candidates, without their decorators.
 * @param {any} store the engine's
 * @returns {(entries: Candidate[]) => Promise<string[]>}
 */
export function candidateTexts(store) {
    return async entries => {
        const texts = new Map();
        for (const [book, those] of Map.groupBy(entries, entry => entry.book)) {
            /** @type {(string | null)[]} */
            const read = await store.worldQuery('entryTexts', { book: BigInt(book), entries: those.map(entry => BigInt(entry.place)) });
            those.forEach((entry, i) => texts.set(entry, parseDecorators(read[i] ?? '')[1]));
        }
        return entries.map(entry => texts.get(entry));
    };
}
