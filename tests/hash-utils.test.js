import { describe, test, expect } from 'bun:test';
import { listCreatorNotes, shallowCharacterData, LIST_CREATOR_NOTES_CHARS, getStringHash, contentHashOf, canonicalStringify } from '../public/scripts/hash-utils.js';

describe('getStringHash', () => {
    test('is deterministic for the same string and seed', () => {
        expect(getStringHash('character.abc', 42)).toBe(getStringHash('character.abc', 42));
    });

    test('produces a different hash for a different seed', () => {
        expect(getStringHash('character.abc', 1)).not.toBe(getStringHash('character.abc', 2));
    });

    test('produces a different hash for a different string', () => {
        expect(getStringHash('character.abc', 7)).not.toBe(getStringHash('character.def', 7));
    });

    test('always returns a finite number, even for a non-string input', () => {
        // @ts-expect-error deliberate non-string input
        expect(getStringHash(null)).toBe(0);
        // @ts-expect-error deliberate non-string input
        expect(getStringHash(undefined)).toBe(0);
        expect(Number.isFinite(getStringHash(''))).toBe(true);
    });

    test('defaults the seed to 0', () => {
        expect(getStringHash('character.abc')).toBe(getStringHash('character.abc', 0));
    });
});

describe('contentHashOf', () => {
    test('is deterministic for the same object', () => {
        expect(contentHashOf({ a: 1, b: 'two' })).toBe(contentHashOf({ a: 1, b: 'two' }));
    });

    test('ignores key order', () => {
        expect(contentHashOf({ a: 1, b: 'two' })).toBe(contentHashOf({ b: 'two', a: 1 }));
    });

    test('changes when content changes', () => {
        expect(contentHashOf({ a: 1 })).not.toBe(contentHashOf({ a: 2 }));
    });
});

describe('canonicalStringify', () => {
    test('sorts object keys at every level', () => {
        expect(canonicalStringify({ b: 1, a: { d: 2, c: 3 } })).toBe(canonicalStringify({ a: { c: 3, d: 2 }, b: 1 }));
    });

    test('omits undefined-valued keys, matching JSON.stringify semantics', () => {
        expect(canonicalStringify({ a: 1, b: undefined })).toBe(canonicalStringify({ a: 1 }));
    });

    test('preserves array order (arrays are not sorted)', () => {
        expect(canonicalStringify([1, 2, 3])).not.toBe(canonicalStringify([3, 2, 1]));
    });
});

describe('listCreatorNotes', () => {
    test('defaults to LIST_CREATOR_NOTES_CHARS code points', () => {
        const notes = 'x'.repeat(LIST_CREATOR_NOTES_CHARS + 50);
        expect(Array.from(shallowCharacterData({ data: { creator_notes: notes } }).creator_notes).length).toBe(LIST_CREATOR_NOTES_CHARS);
    });

    test('cuts to the given number of code points and keeps shorter notes whole', () => {
        expect(listCreatorNotes('abcdef', 3)).toBe('abc');
        expect(listCreatorNotes('ab', 3)).toBe('ab');
    });

    test('never splits a surrogate pair', () => {
        expect(listCreatorNotes('a\u{1F600}b', 2)).toBe('a\u{1F600}');
        expect(listCreatorNotes('\u{1F600}\u{1F600}', 1)).toBe('\u{1F600}');
    });

    test('returns nothing for a non-string or a length of 0', () => {
        for (const notes of [undefined, null, 7, {}, ['a']]) expect(listCreatorNotes(notes, 5)).toBe('');
        expect(listCreatorNotes('abc', 0)).toBe('');
    });
});
