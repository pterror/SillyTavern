import { getStringHash } from './hash-utils.js';

/** View setting holding the seed for the character list's random sort. */
export const RANDOM_SORT_SEED = 'character_list/random_seed';

/**
 * `get` may return the seed as a number or a numeric string.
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
