import { getStringHash } from './hash-utils.js';

/** The view setting keeping the character list's random order's seed. */
export const RANDOM_SORT_SEED = 'character_list/random_seed';

/**
 * Where a seed is kept: a value by name, a number or the text of one.
 * @typedef {{ get(name: string): unknown, set(name: string, value: number): void }} SeedStore
 */

export function mintRandomSortSeed() {
    return Math.floor(Math.random() * 0x100000000);
}

/**
 * @param {SeedStore} store
 * @param {string} [name]
 */
export function getRandomSortSeed(store, name = RANDOM_SORT_SEED) {
    const stored = store.get(name);
    if (stored !== null && stored !== undefined && stored !== '') {
        const parsed = Number(stored);
        if (Number.isFinite(parsed)) {
            return parsed;
        }
    }
    return rerollRandomSortSeed(store, name);
}

/**
 * @param {SeedStore} store
 * @param {string} [name]
 */
export function rerollRandomSortSeed(store, name = RANDOM_SORT_SEED) {
    const seed = mintRandomSortSeed();
    store.set(name, seed);
    return seed;
}

export function compareByRandomSeed(aKey, bKey, seed) {
    return getStringHash(aKey, seed) - getStringHash(bKey, seed);
}
