import { describe, test, expect, jest, beforeEach } from 'bun:test';

const { characters, charactersStore, cacheCharacter, retainCachedCharacters } = await import('../public/scripts/character-store.js');
const alpha = { id: '1', name: 'Alpha' };
const gamma = { id: '2', name: 'Gamma' };
const delta = { id: '3', name: 'Delta' };

const held = () => characters.map(character => character.name).sort();

beforeEach(() => {
    for (const character of [...characters]) {
        charactersStore.remove(character.id);
    }
    for (const character of [alpha, gamma, delta]) {
        charactersStore.create(character);
    }
});

describe('cacheCharacter', () => {
    test('caches a full card and rejects a shallow row', () => {
        const full = { id: '4', name: 'Full', description: 'd', shallow: false };
        const row = { id: '5', name: 'Row', shallow: true };
        expect(cacheCharacter(full)).toBe(full);
        expect(charactersStore.get(full.id)).toBe(full);

        expect(() => cacheCharacter(row)).toThrow(TypeError);
        expect(charactersStore.has(row.id)).toBe(false);
    });

    test('keeps a cached character when given its shallow row', () => {
        expect(cacheCharacter({ id: gamma.id, name: 'Gamma', shallow: true })).toBe(gamma);
    });
});

describe('charactersStore retention', () => {
    test('keeps the ids a retainCachedCharacters() callback returns and releases the rest', () => {
        jest.useFakeTimers();
        const stop = retainCachedCharacters(() => [gamma.id]);
        try {
            charactersStore.create({ id: '4', name: 'Eps' });
            jest.advanceTimersByTime(5000);
            expect(held()).toEqual(['Gamma']);
        } finally {
            stop();
            jest.useRealTimers();
        }
    });
});
