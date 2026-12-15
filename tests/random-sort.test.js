import { describe, test, expect, jest } from 'bun:test';
import {
    RANDOM_SORT_SEED,
    mintRandomSortSeed,
    getRandomSortSeed,
    rerollRandomSortSeed,
    compareByRandomSeed,
} from '../public/scripts/random-sort.js';

function makeStorage(initial = {}) {
    const state = { ...initial };
    return {
        state,
        get: jest.fn(key => state[key]),
        set: jest.fn((key, value) => { state[key] = value; }),
    };
}

describe('mintRandomSortSeed', () => {
    test('produces a 32-bit-range integer', () => {
        for (let i = 0; i < 50; i++) {
            const seed = mintRandomSortSeed();
            expect(Number.isInteger(seed)).toBe(true);
            expect(seed).toBeGreaterThanOrEqual(0);
            expect(seed).toBeLessThan(0x100000000);
        }
    });
});

describe('getRandomSortSeed', () => {
    test('mints and persists a seed when none is stored', () => {
        const storage = makeStorage();
        const seed = getRandomSortSeed(storage);
        expect(Number.isFinite(seed)).toBe(true);
        expect(storage.set).toHaveBeenCalledWith(RANDOM_SORT_SEED, seed);
    });

    test('returns the already-stored seed without minting a new one', () => {
        const storage = makeStorage({ [RANDOM_SORT_SEED]: '12345' });
        const seed = getRandomSortSeed(storage);
        expect(seed).toBe(12345);
        expect(storage.set).not.toHaveBeenCalled();
    });

    test('re-mints if the stored value is garbage', () => {
        const storage = makeStorage({ [RANDOM_SORT_SEED]: 'not-a-number' });
        const seed = getRandomSortSeed(storage);
        expect(Number.isFinite(seed)).toBe(true);
        expect(storage.set).toHaveBeenCalled();
    });
});

describe('rerollRandomSortSeed', () => {
    test('persists a new seed, overwriting whatever was stored', () => {
        const storage = makeStorage({ [RANDOM_SORT_SEED]: '1' });
        const seed = rerollRandomSortSeed(storage);
        expect(storage.state[RANDOM_SORT_SEED]).toBe(seed);
    });

    test('changes the seed and the order', () => {
        const storage = makeStorage({ [RANDOM_SORT_SEED]: '1' });
        const before = getRandomSortSeed(storage);
        const after = rerollRandomSortSeed(storage);
        expect(after).not.toBe(before);
    });
});

describe('compareByRandomSeed', () => {
    const keys = ['character.a', 'character.b', 'character.c', 'character.d', 'group.1', 'group.2'];

    test('gives a stable order for one seed', () => {
        const seed = 999;
        const order1 = [...keys].sort((a, b) => compareByRandomSeed(a, b, seed));
        const order2 = [...keys].sort((a, b) => compareByRandomSeed(a, b, seed));
        expect(order1).toEqual(order2);
    });

    test('gives a different order for a different seed', () => {
        const orderA = [...keys].sort((a, b) => compareByRandomSeed(a, b, 1));
        const orderB = [...keys].sort((a, b) => compareByRandomSeed(a, b, 2));
        expect(orderA).not.toEqual(orderB);
    });

    test('keeps the relative order of a narrowed set', () => {
        const seed = 424242;
        const fullOrder = [...keys].sort((a, b) => compareByRandomSeed(a, b, seed));
        const narrowed = keys.filter(k => k !== 'character.b' && k !== 'group.1');
        const narrowedOrder = [...narrowed].sort((a, b) => compareByRandomSeed(a, b, seed));
        expect(narrowedOrder).toEqual(fullOrder.filter(k => narrowed.includes(k)));
    });
});
