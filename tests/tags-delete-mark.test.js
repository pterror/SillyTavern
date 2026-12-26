import { describe, test, expect, beforeAll, beforeEach, afterEach, jest } from 'bun:test';
import { A_THING, NamedThings, storedTagDefinitions, storedTagNameStyle } from './tag-store-reads.js';

/** @type {Awaited<ReturnType<typeof import('./converted-user.fixture.js').emptyUser>>} */
let user;
/** @type {typeof import('./converted-user.fixture.js')} */
let fixture;
/** @type {NamedThings} */
let things;
/** @type {typeof import('../src/tag-ports.js').tagsById} */
let tagsById;
beforeAll(async () => {
    fixture = await import('./converted-user.fixture.js');
    ({ tagsById } = await import('../src/tag-ports.js'));
});

beforeEach(async () => {
    things = new NamedThings();
    user = await fixture.emptyUser('st-tags-delete-mark-test-');
    globalThis.DATA_ROOT = user.dataRoot;
});

afterEach(async () => {
    jest.restoreAllMocks();
    await user.close();
});

function cardJson(name, tags = []) {
    return JSON.stringify({
        name,
        spec: 'chara_card_v2',
        spec_version: '2.0',
        data: { name, tags, creator: '', character_version: '', creator_notes: '', extensions: { fav: false, world: '' } },
    });
}

async function seedCharacter(name, tags = []) {
    const { id } = await user.store.lib.writeCard({ avatar: `${name}.png` }, cardJson(name, tags));
    things.set(name, id);
    return id;
}

async function seedHistory(name) {
    things.set(name, await fixture.writeHistory(user.store.lib, { name }));
}

async function saveTags(ids) {
    for (const id of ids) await user.store.lib.tags.create({ id, name: `name-${id}` });
}

async function assign(name, tagId) {
    expect((await user.store.lib.tags.assign(things.id(name), tagId)).result).toBe('ok');
}

async function deleteTag(id, mergeInto) {
    return user.store.lib.tags.delete(id, mergeInto);
}

async function listedTagIds() {
    return (await storedTagDefinitions(user.store.lib)).map(t => t.id).sort();
}

const feedEnd = async () => (await user.store.lib.store.tagFeed('tags', 0n, 0)).end;

async function tagsFor(names) {
    return things.named(await user.store.lib.tags.tagIdsFor(names.map(name => things.id(name))));
}

async function seedLibrary() {
    await saveTags(['x', 'y', 'z', 'd']);
    for (const c of ['c1', 'c2', 'c3', 'c4', 'c5']) await seedCharacter(c);
    await seedHistory('g1');
    await seedHistory('g2');
    await assign('c1', 'x');
    await assign('c2', 'x');
    await assign('c2', 'y');
    await assign('c3', 'y');
    await assign('c4', 'z');
    await assign('c5', 'd');
    await assign('g1', 'x');
    await assign('g2', 'z');
}

const everything = { within: { characters: true, histories: true }, sortField: 'name', limit: 100 };

async function queryIds(tags) {
    const result = await user.store.lib.query({ ...everything, tags, includeRows: true, includeTotal: true });
    return { ids: result.rows.map(r => r.item.name).sort(), total: result.total };
}

describe('tags.delete', () => {
    test('returns the merge target and its definition', async () => {
        await seedLibrary();
        expect(await deleteTag('x', 'y')).toMatchObject({ rejected: [], mergedInto: 'y', target: { id: 'y', name: 'name-y' } });
        expect(await deleteTag('d')).toEqual({ rejected: [], mergedInto: null, target: null });
    });

    test('rejects an invalid merge target without writing', async () => {
        await seedLibrary();
        await deleteTag('d');
        const before = await feedEnd();

        expect(await deleteTag('x', 'nope')).toEqual({ rejected: [{ id: 'nope', reason: 'missing' }], mergedInto: null, target: null });
        expect(await deleteTag('z', 'z')).toEqual({ rejected: [{ id: 'z', reason: 'same' }], mergedInto: null, target: null });
        expect(await deleteTag('x', 'd')).toEqual({ rejected: [{ id: 'd', reason: 'deleted' }], mergedInto: null, target: null });

        expect(await feedEnd()).toBe(before);
        expect((await tagsFor(['c1', 'c2', 'g1']))).toEqual({ c1: ['x'], c2: ['x', 'y'], g1: ['x'] });
    });

    test('follows a deleted merge target to its own target', async () => {
        await seedLibrary();
        await deleteTag('y', 'z');
        expect(await deleteTag('x', 'y')).toMatchObject({ rejected: [], mergedInto: 'z', target: { id: 'z' } });
    });

    test('moves tags merged into the deleted tag onto its target', async () => {
        await seedLibrary();
        await deleteTag('x', 'y');
        await deleteTag('y', 'z');
        expect((await tagsFor(['c1', 'c2', 'g1']))).toEqual({ c1: ['z'], c2: ['z'], g1: ['z'] });
    });

    test('keeps the first merge target on a second delete', async () => {
        await seedLibrary();
        await deleteTag('x', 'y');
        expect(await deleteTag('x', 'z')).toEqual({ rejected: [{ id: 'x', reason: 'deleted' }], mergedInto: null, target: null });
        expect(await tagsFor(['c1'])).toEqual({ c1: ['y'] });
    });

    test('writes nothing for an unknown id', async () => {
        await seedLibrary();
        const before = await feedEnd();
        expect(await deleteTag('ghost', 'y')).toEqual({ rejected: [{ id: 'ghost', reason: 'missing' }], mergedInto: null, target: null });
        expect(await feedEnd()).toBe(before);
    });
});

describe('entity tag lists', () => {
    test('has y once for x and y', async () => {
        await seedLibrary();
        await deleteTag('x', 'y');
        await deleteTag('d');
        expect(await tagsFor(['c1', 'c2', 'c3', 'c4', 'c5', 'g1', 'g2'])).toEqual({
            'c1': ['y'], c2: ['y'], c3: ['y'], c4: ['z'], c5: [], g1: ['y'], g2: ['z'],
        });
    });

    test('resolves a merged id through merge chains', async () => {
        await seedLibrary();
        await deleteTag('x', 'y');
        await deleteTag('y', 'z');
        await deleteTag('d');
        expect(await tagsById(user.store.lib.tags, ['x', 'd'])).toEqual([]);
        expect((await user.store.lib.tags.status(['x', 'd'])).map(status => [status.state, status.into])).toEqual([['deleted', 'z'], ['deleted', undefined]]);
    });
});

describe('tag filters with merged tags', () => {
    test('matches rows of x when including y', async () => {
        await seedLibrary();
        await deleteTag('x', 'y');
        expect(await queryIds({ include: ['y'] })).toEqual({ ids: ['c1', 'c2', 'c3', 'g1'], total: 4 });
    });

    test('includes y when including x', async () => {
        await seedLibrary();
        await deleteTag('x', 'y');
        expect(await queryIds({ include: ['x'] })).toEqual({ ids: ['c1', 'c2', 'c3', 'g1'], total: 4 });
    });

    test('counts x and y as one tag in and-mode', async () => {
        await seedLibrary();
        await assign('c1', 'z');
        await deleteTag('x', 'y');
        expect(await queryIds({ include: ['y', 'z'], mode: 'and' })).toEqual({ ids: ['c1'], total: 1 });
        expect(await queryIds({ include: ['x', 'y'], mode: 'and' })).toEqual({ ids: ['c1', 'c2', 'c3', 'g1'], total: 4 });
    });

    test('excludes rows of x when excluding y', async () => {
        await seedLibrary();
        await deleteTag('x', 'y');
        expect(await queryIds({ exclude: ['y'] })).toEqual({ ids: ['c4', 'c5', 'g2'], total: 3 });
    });

    test('ignores a tag deleted without a target', async () => {
        await seedLibrary();
        await deleteTag('d');
        expect(await queryIds({ include: ['d'] })).toEqual({ ids: [], total: 0 });
        expect(await queryIds({ include: ['d', 'z'], mode: 'and' })).toEqual({ ids: [], total: 0 });
        expect(await queryIds({ include: ['d', 'z'], mode: 'or' })).toEqual({ ids: ['c4', 'g2'], total: 2 });
        expect(await queryIds({ exclude: ['d'] })).toEqual({ ids: ['c1', 'c2', 'c3', 'c4', 'c5', 'g1', 'g2'], total: 7 });
    });

    test('applies to an id list with a tag filter', async () => {
        await seedLibrary();
        await deleteTag('x', 'y');
        const among = async (/** @type {string[]} */ names, /** @type {object} */ tags) =>
            (await user.store.lib.query({ ...everything, ids: names.map(name => things.id(name)), tags })).rows.map(r => r.item.name).sort();
        expect(await among(['c1', 'c4', 'g1'], { include: ['y'] })).toEqual(['c1', 'g1']);
        expect(await among(['c1', 'c2'], { include: ['x', 'y'], mode: 'and' })).toEqual(['c1', 'c2']);
    });
});

describe('usage counts', () => {

    test('keeps a target used only through x from pruning', async () => {
        await saveTags(['x', 'y', 'u']);
        await seedCharacter('c1');
        await assign('c1', 'x');
        await deleteTag('x', 'y');
        expect(await user.store.lib.tags.countUnused()).toBe(1);
        expect(await user.store.lib.tags.prune(10)).toEqual(['u']);
        expect(await listedTagIds()).toEqual(['y']);
    });
});

describe('writes naming a deleted tag', () => {

    test('removes nothing when unassigning x', async () => {
        await seedLibrary();
        await deleteTag('x', 'y');
        expect(await user.store.lib.tags.unassign(things.id('c2'), 'x')).toBe('deleted');
        expect(await tagsFor(['c1', 'c2'])).toEqual({ c1: ['y'], c2: ['y'] });
    });

    test('resolves a card tag named like x to y', async () => {
        await saveTags(['x', 'y']);
        await deleteTag('x', 'y');
        const seeded = await user.store.lib.tags.seedCardTags(await seedCharacter('card', ['name-x']));
        expect(seeded.tagIds).toEqual(['y']);
        expect(seeded.tagDefinitions.map(t => t.id)).toEqual(['y']);
        expect(await tagsFor(['card'])).toEqual({ card: ['y'] });
    });

    test('does not resolve a card tag to a tag deleted without a target', async () => {
        await saveTags(['d']);
        await deleteTag('d');
        const seeded = await user.store.lib.tags.seedCardTags(await seedCharacter('card', ['name-d']));
        expect(seeded.tagIds).toHaveLength(1);
        expect(seeded.tagIds[0]).not.toBe('d');
        expect(seeded.tagDefinitions[0].name).toBe('name-d');
    });
});

describe('tags.create and tags.edit', () => {
    test('says what was rejected by create', async () => {
        await saveTags(['m']);
        await deleteTag('m');
        jest.spyOn(console, 'warn').mockImplementation(() => {});
        expect(await user.store.lib.tags.create({ id: 'n', name: 'New' })).toEqual({ rejected: [], tag: { id: 'n', name: 'New', sort_order: 1, thing: A_THING } });
        expect(await user.store.lib.tags.create({ id: 'n', name: 'Again' })).toEqual({ rejected: [{ id: 'n', reason: 'exists' }] });
        expect(await user.store.lib.tags.create({ id: 'm', name: 'Back' })).toEqual({ rejected: [{ id: 'm', reason: 'deleted' }] });
        expect((await storedTagDefinitions(user.store.lib)).find(t => t.id === 'n')).toEqual({ id: 'n', name: 'New', sort_order: 1, thing: A_THING });
    });

    test('says what was rejected by edit', async () => {
        await saveTags(['a', 'm']);
        await deleteTag('m');
        jest.spyOn(console, 'warn').mockImplementation(() => {});
        expect(await user.store.lib.tags.edit('a', { color: 'red' })).toEqual({ rejected: [] });
        expect(await user.store.lib.tags.edit('ghost', { name: 'G' })).toEqual({ rejected: [{ id: 'ghost', reason: 'missing' }] });
        expect(await user.store.lib.tags.edit('m', { name: 'M' })).toEqual({ rejected: [{ id: 'm', reason: 'deleted' }] });
        expect((await storedTagDefinitions(user.store.lib)).find(t => t.id === 'a')).toEqual({ id: 'a', name: 'name-a', sort_order: 1, thing: A_THING });
        expect(await storedTagNameStyle(user.store.lib, 'a')).toEqual({ rest: [{ property: 'background-color', value: 'red' }] });
        expect((await storedTagDefinitions(user.store.lib)).find(t => t.id === 'ghost')).toBeUndefined();
    });
});
