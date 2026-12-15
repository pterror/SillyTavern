import { bookKey } from '../world-info-keys.js';
import { WORLD_INFO_BOOKS } from './settings.js';

// Slot 2 held the world the lorebook editor last opened, the setting `world_info/last_opened` now; nothing reads it.
export const CHOICE = Object.freeze({ selected: 0, lorebook: 1 });

export const SELECTION_FIELD = WORLD_INFO_BOOKS.name;

const PAGE = 1000;

/**
 * @typedef {{ selected?: string[], personas: Map<string, string> }} Chosen
 */

/**
 * @param {bigint} owner
 * @param {number} slot
 * @param {string[]} names
 */
export function chooseRecord(owner, slot, names) {
    return { kind: 'bookChoose', owner, slot, keys: names.map(bookKey).filter(k => k !== '').join('\n') };
}

/**
 * @param {import('../library-engine.js').LibraryEngine} lib
 * @param {bigint[]} owners
 * @returns {Promise<Map<bigint, Map<number, string[]>>>}
 */
export async function readChoices(lib, owners) {
    /** @type {Map<bigint, Map<number, string[]>>} */
    const out = new Map();
    for (let i = 0; i < owners.length; i += PAGE) {
        const part = owners.slice(i, i + PAGE);
        /** @type {{ slot: number, books: { id: bigint, key: string | null }[] }[][]} */
        const ownerSlots = await lib.store.worldQuery('choices', { owners: part });
        part.forEach((owner, n) => {
            out.set(owner, new Map(ownerSlots[n].map(s => [s.slot, s.books.map(b => b.key).filter(k => typeof k === 'string')])));
        });
    }
    return out;
}

/**
 * @param {unknown} value
 * @returns {{ rest: Record<string, unknown>, names: string[] } | null}
 */
export function selectionOf(value) {
    if (typeof value === 'string') return { rest: {}, names: value ? [value] : [] };
    if (Array.isArray(value)) return { rest: {}, names: namesIn(value) };
    if (!value || typeof value !== 'object') return null;
    const { globalSelect, ...rest } = /** @type {Record<string, unknown>} */ (value);
    return { rest, names: Array.isArray(globalSelect) ? namesIn(globalSelect) : [] };
}

/**
 * @param {unknown[]} list
 * @returns {string[]}
 */
function namesIn(list) {
    return [...new Set(/** @type {string[]} */ (list.filter(n => typeof n === 'string' && n !== '')))];
}
