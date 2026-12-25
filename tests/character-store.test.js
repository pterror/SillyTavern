import { describe, test, expect, jest, beforeEach } from 'bun:test';

const { characters, charactersStore, setOpenGroupId, setCharacterId, cacheCharacter, retainCachedCharacters } = await import('../public/scripts/character-store.js');
const { groups, groupsStore, retainCachedGroups } = await import('../public/scripts/group-store.js');
retainCachedGroups(() => groups.map(group => group.id));

const alpha = { id: '1', name: 'Alpha' };
const gamma = { id: '2', name: 'Gamma' };
const delta = { id: '3', name: 'Delta' };

const pair = { id: 'pair', name: 'Pair', members: [alpha.id, gamma.id] };

const held = () => characters.map(character => character.name).sort();

beforeEach(() => {
    setCharacterId(undefined);
    setOpenGroupId(null);
    for (const group of [...groups]) groupsStore.remove(group.id);
    groupsStore.create(pair);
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
        expect(() => setCharacterId(row)).toThrow(TypeError);
    });

    test('keeps a cached character when given its shallow row', () => {
        expect(cacheCharacter({ id: gamma.id, name: 'Gamma', shallow: true })).toBe(gamma);
    });
});

describe('charactersStore retention', () => {
    test('keeps the open character and group members and releases the rest', () => {
        jest.useFakeTimers();
        try {
            setOpenGroupId('pair');
            setCharacterId(delta.id);
            jest.advanceTimersByTime(5000);
            expect(held()).toEqual(['Alpha', 'Delta', 'Gamma']);

            setOpenGroupId(null);
            jest.advanceTimersByTime(5000);
            expect(held()).toEqual(['Delta']);
        } finally {
            jest.useRealTimers();
        }
    });

    test('keeps the ids a retainCachedCharacters() callback returns', () => {
        jest.useFakeTimers();
        const stop = retainCachedCharacters(() => [gamma.id]);
        try {
            setCharacterId(alpha.id);
            jest.advanceTimersByTime(5000);
            expect(held()).toEqual(['Alpha', 'Gamma']);
        } finally {
            stop();
            jest.useRealTimers();
        }
    });
});
