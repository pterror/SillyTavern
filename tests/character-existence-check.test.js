import { describe, test, expect, jest, beforeEach, beforeAll } from '@jest/globals';

const existsMock = jest.fn();
jest.unstable_mockModule('../public/scripts/character-repository.js', () => ({
    characterRepository: { exists: existsMock },
}));

/** @type {typeof import('../public/scripts/character-existence-check.js').checkCharactersExistOrNull} */
let checkCharactersExistOrNull;

beforeAll(async () => {
    ({ checkCharactersExistOrNull } = await import('../public/scripts/character-existence-check.js'));
});

beforeEach(() => {
    existsMock.mockReset();
});

describe('checkCharactersExistOrNull()', () => {
    test('returns an empty object without calling exists() for an empty id list', async () => {
        const result = await checkCharactersExistOrNull([]);
        expect(result).toEqual({});
        expect(existsMock).not.toHaveBeenCalled();
    });

    test('returns null when exists() rejects', async () => {
        existsMock.mockRejectedValue(new Error('network down'));
        const result = await checkCharactersExistOrNull(['a', 'b']);
        expect(result).toBeNull();
    });

});
