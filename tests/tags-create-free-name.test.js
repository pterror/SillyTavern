import { describe, test, expect, beforeAll, beforeEach, afterEach } from 'bun:test';
import { A_THING, storedTagDefinitions, storedTagNameStyle } from './tag-store-reads.js';

/** @type {Awaited<ReturnType<typeof import('./converted-user.fixture.js').emptyUser>>} */
let user;
/** @type {typeof import('./converted-user.fixture.js')} */
let fixture;
beforeAll(async () => {
    fixture = await import('./converted-user.fixture.js');
});

beforeEach(async () => {
    user = await fixture.emptyUser('st-tags-create-free-name-test-');
    globalThis.DATA_ROOT = user.dataRoot;
});

afterEach(() => user.close());

/**
 * @param {string} id
 * @returns {Promise<string>}
 */
async function storedName(id) {
    const found = (await storedTagDefinitions(user.store.lib)).find(tag => tag.id === id);
    return found?.name;
}

describe('tags.create with freeName', () => {
    test('numbers a taken base name as getFreeName() does', async () => {
        const names = [];
        for (const id of ['a', 'b', 'c']) {
            const body = await user.store.lib.tags.create({ id, name: 'New Tag' }, { freeName: true });
            expect(body.rejected).toEqual([]);
            expect(body.tag.id).toBe(id);
            names.push(body.tag.name);
            expect(await storedName(id)).toBe(body.tag.name);
        }
        expect(names).toEqual(['New Tag', 'New Tag #1', 'New Tag #2']);
    });

    test('takes the first free number ignoring case and accents', async () => {
        await user.store.lib.tags.create({ id: 'x', name: 'néw TAG' });
        await user.store.lib.tags.create({ id: 'y', name: 'New Tag #2' });

        expect((await user.store.lib.tags.create({ id: 'a', name: 'New Tag' }, { freeName: true })).tag.name).toBe('New Tag #1');
        expect((await user.store.lib.tags.create({ id: 'b', name: 'New Tag' }, { freeName: true })).tag.name).toBe('New Tag #3');
    });

    test('reuses the name of a deleted tag', async () => {
        await user.store.lib.tags.create({ id: 'x', name: 'New Tag' });
        await user.store.lib.tags.delete('x', null);

        expect((await user.store.lib.tags.create({ id: 'a', name: 'New Tag' }, { freeName: true })).tag.name).toBe('New Tag');
    });

    test('returns the manual sort order given to the tag', async () => {
        await user.store.lib.tags.create({ id: 'x', name: 'X', sort_order: 41 });

        const body = await user.store.lib.tags.create({ id: 'a', name: 'New Tag', folder_type: 'OPEN' }, { freeName: true });
        expect(body.tag).toEqual({ id: 'a', name: 'New Tag', folder_type: 'OPEN', sort_order: 42, thing: A_THING });
    });

    test('stores upstream colors of a created tag as its style', async () => {
        const body = await user.store.lib.tags.create({ id: 'a', name: 'A', color: '#112233', color2: 'white' });
        expect(body.tag).toEqual({ id: 'a', name: 'A', sort_order: 1, thing: A_THING });
        expect(await storedTagNameStyle(user.store.lib, 'a')).toEqual({ rest: [{ property: 'background-color', value: '#112233' }, { property: 'color', value: 'white' }] });
    });

    test('stores the name as given without freeName', async () => {
        expect((await user.store.lib.tags.create({ id: 'x', name: 'New Tag' }))).toEqual({ rejected: [], tag: { id: 'x', name: 'New Tag', sort_order: 1, thing: A_THING } });
        expect((await user.store.lib.tags.create({ id: 'y', name: 'New Tag' }))).toEqual({ rejected: [], tag: { id: 'y', name: 'New Tag', sort_order: 2, thing: A_THING } });
        expect((await user.store.lib.tags.create({ id: 'z', name: 'New Tag' }, { freeName: false }))).toEqual({ rejected: [], tag: { id: 'z', name: 'New Tag', sort_order: 3, thing: A_THING } });
        expect(await storedName('z')).toBe('New Tag');
    });

    test('returns no name or tag for a rejected create', async () => {
        await user.store.lib.tags.create({ id: 'x', name: 'New Tag' });

        const body = await user.store.lib.tags.create({ id: 'x', name: 'Other' }, { freeName: true });
        expect(body).toEqual({ rejected: [{ id: 'x', reason: 'exists' }] });
        expect(await storedName('x')).toBe('New Tag');
    });
});
