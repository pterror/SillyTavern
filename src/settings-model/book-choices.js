import { WORLD_INFO_BOOKS } from './settings.js';

// Slots 1 and 2 are retired and may still be stored: never reuse them.
export const CHOICE = Object.freeze({ selected: 0 });

export const SELECTION_FIELD = WORLD_INFO_BOOKS.name;

const PAGE = 1000;

/**
 * @param {bigint} owner
 * @param {number} slot
 * @param {string[]} books ids, each once
 */
export function chooseRecord(owner, slot, books) {
    return { kind: 'bookChoose', owner, slot, books: books.join(' ') };
}

/**
 * @param {import('../library-engine.js').LibraryEngine} lib
 * @param {bigint[]} owners
 * @returns {Promise<Map<bigint, Map<number, string[]>>>} ids of lorebooks by slot, without those in the bin
 */
export async function readChoices(lib, owners) {
    /** @type {Map<bigint, Map<number, string[]>>} */
    const out = new Map();
    for (let i = 0; i < owners.length; i += PAGE) {
        const part = owners.slice(i, i + PAGE);
        /** @type {{ slot: number, books: { id: bigint, name: string | null }[] }[][]} */
        const ownerSlots = await lib.store.worldQuery('choices', { owners: part });
        part.forEach((owner, n) => {
            out.set(owner, new Map(ownerSlots[n].map(s => [s.slot, s.books.filter(b => b.name !== null).map(b => String(b.id))])));
        });
    }
    return out;
}

/**
 * @param {unknown} value
 * @returns {{ rest: Record<string, unknown>, books: string[] } | null} `books`: ids; in upstream's settings, names
 */
export function selectionOf(value) {
    if (typeof value === 'string') return { rest: {}, books: value ? [value] : [] };
    if (Array.isArray(value)) return { rest: {}, books: distinctTexts(value) };
    if (!value || typeof value !== 'object') return null;
    const { globalSelect, ...rest } = /** @type {Record<string, unknown>} */ (value);
    return { rest, books: Array.isArray(globalSelect) ? distinctTexts(globalSelect) : [] };
}

/**
 * @param {unknown[]} list
 * @returns {string[]}
 */
function distinctTexts(list) {
    return [...new Set(/** @type {string[]} */ (list.filter(n => typeof n === 'string' && n !== '')))];
}
