import { describe, test, expect, jest, beforeEach } from 'bun:test';

const { characters, charactersStore, setOpenGroupId, setCharacterId, cacheCharacter, retainCachedCharacters } = await import('../public/scripts/character-store.js');
const { groups, groupsStore, retainCachedGroups } = await import('../public/scripts/group-store.js');
retainCachedGroups(() => groups.map(group => group.id));

const alpha = { avatar: 'alpha.png', name: 'Alpha' };
const gamma = { avatar: 'gamma.png', name: 'Gamma' };
const delta = { avatar: 'delta.png', name: 'Delta' };

const pair = { id: 'pair', name: 'Pair', members: ['alpha.png', 'gamma.png'] };

beforeEach(() => {
    setCharacterId(undefined);
    setOpenGroupId(null);
    for (const group of [...groups]) groupsStore.remove(group.id);
    groupsStore.create(pair);
    for (const character of [...characters]) {
        charactersStore.remove(character.avatar);
    }
    for (const character of [alpha, gamma, delta]) {
        charactersStore.create(character);
    }
});

describe('cacheCharacter', () => {
    test('caches a full card and rejects a shallow row', () => {
        const full = { avatar: 'full.png', name: 'Full', description: 'd', shallow: false };
        expect(cacheCharacter(full)).toBe(full);
        expect(charactersStore.get('full.png')).toBe(full);

        expect(() => cacheCharacter({ avatar: 'row.png', name: 'Row', shallow: true })).toThrow(TypeError);
        expect(charactersStore.has('row.png')).toBe(false);
        expect(() => setCharacterId({ avatar: 'row.png', name: 'Row', shallow: true })).toThrow(TypeError);
    });

    test('keeps a cached character when given its shallow row', () => {
        expect(cacheCharacter({ avatar: 'gamma.png', name: 'Gamma', shallow: true })).toBe(gamma);
    });
});

describe('charactersStore retention', () => {
    test('keeps the open character and group members and releases the rest', () => {
        jest.useFakeTimers();
        try {
            setOpenGroupId('pair');
            setCharacterId('delta.png');
            jest.advanceTimersByTime(5000);
            expect(characters.map(character => character.avatar).sort()).toEqual(['alpha.png', 'delta.png', 'gamma.png']);

            setOpenGroupId(null);
            jest.advanceTimersByTime(5000);
            expect(characters.map(character => character.avatar)).toEqual(['delta.png']);
        } finally {
            jest.useRealTimers();
        }
    });

    test('keeps the avatars a retainCachedCharacters() callback returns', () => {
        jest.useFakeTimers();
        const stop = retainCachedCharacters(() => ['gamma.png']);
        try {
            setCharacterId('alpha.png');
            jest.advanceTimersByTime(5000);
            expect(characters.map(character => character.avatar).sort()).toEqual(['alpha.png', 'gamma.png']);
        } finally {
            stop();
            jest.useRealTimers();
        }
    });
});
