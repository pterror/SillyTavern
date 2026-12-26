import { describe, test, expect, beforeAll, beforeEach, afterEach } from 'bun:test';

/** @type {Awaited<ReturnType<typeof import('./converted-user.fixture.js').emptyUser>>} */
let user;
/** @type {typeof import('./converted-user.fixture.js')} */
let fixture;
beforeAll(async () => {
    fixture = await import('./converted-user.fixture.js');
});

beforeEach(async () => {
    user = await fixture.emptyUser('st-tags-by-names-test-');
    globalThis.DATA_ROOT = user.dataRoot;
});

afterEach(() => user.close());

/**
 * @param {string} id
 * @param {string} name
 */
async function create(id, name) {
    expect((await user.store.lib.tags.create({ id, name })).rejected).toEqual([]);
}

describe('tags.findByNames', () => {
    test('finds tags by name ignoring case and accents', async () => {
        await create('a', 'Café');
        await create('b', 'Serious');

        const found = await user.store.lib.tags.findByNames(['serious', 'CAFE', 'Nope', 'serious']);
        expect(found.map(entry => [entry.name, entry.tag?.id ?? null])).toEqual([['serious', 'b'], ['CAFE', 'a'], ['Nope', null]]);
        expect(found[1].tag).toEqual(expect.objectContaining({ id: 'a', name: 'Café' }));
    });

    test('picks the first created of several same-named tags', async () => {
        await create('first', 'Same');
        await create('second', 'same');

        const found = await user.store.lib.tags.findByNames(['SAME']);
        expect(found[0].tag.id).toBe('first');
    });

    test('resolves a deleted tag to its merge target', async () => {
        await create('old', 'Old');
        await create('new', 'New');
        await create('gone', 'Gone');
        await user.store.lib.tags.delete('old', 'new');
        await user.store.lib.tags.delete('gone', null);

        const found = await user.store.lib.tags.findByNames(['Old', 'Gone']);
        expect(found[0].tag?.id).toBe('new');
        expect(found[1].tag).toBeNull();
    });

    test('prefers a live tag over a deleted tag\'s target', async () => {
        await create('old', 'Old');
        await create('new', 'New');
        await user.store.lib.tags.delete('old', 'new');
        await create('again', 'old');

        const found = await user.store.lib.tags.findByNames(['Old']);
        expect(found[0].tag?.id).toBe('again');
    });

    test('uses the last deleted of several same-named deleted tags', async () => {
        for (const [id, name] of [['a', 'Dup'], ['b', 'dup'], ['x', 'X'], ['y', 'Y']]) await create(id, name);
        await user.store.lib.tags.delete('a', 'x');
        await user.store.lib.tags.delete('b', 'y');
        expect((await user.store.lib.tags.findByNames(['DUP']))[0].tag?.id).toBe('y');

        await create('c', 'Dup');
        await user.store.lib.tags.delete('c', null);
        expect((await user.store.lib.tags.findByNames(['dup']))[0].tag).toBeNull();
    });
});
