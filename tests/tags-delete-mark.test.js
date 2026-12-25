import { describe, test, expect, beforeAll, afterAll, beforeEach, afterEach, jest } from 'bun:test';
import { A_THING, EMPTY_NAME_STYLES, NamedThings, storedTagDefinitions, storedTagNameStyle } from './tag-store-reads.js';

/** @type {Awaited<ReturnType<typeof import('./converted-user.fixture.js').emptyUser>>} */
let user;
/** @type {typeof import('./converted-user.fixture.js')} */
let fixture;
/** @type {NamedThings} */
let things;
/** @type {import('node:http').Server} */
let server;
let baseUrl;

beforeAll(async () => {

    fixture = await import('./converted-user.fixture.js');
    const { router } = await import('../src/endpoints/tags.js');
    const express = (await import('express')).default;
    const app = express();
    app.use(express.json());
    app.use((req, res, next) => {
        req.user = user.user;
        next();
    });
    app.use('/api/tags', router);
    server = app.listen(0, '127.0.0.1');
    await new Promise(resolve => server.once('listening', resolve));
    baseUrl = `http://127.0.0.1:${server.address().port}`;
});

afterAll(() => new Promise(resolve => server.close(resolve)));

beforeEach(async () => {
    things = new NamedThings();
    user = await fixture.emptyUser('st-tags-delete-mark-test-');
    globalThis.DATA_ROOT = user.dataRoot;
});

afterEach(async () => {
    jest.restoreAllMocks();
    await user.close();
});

async function post(urlPath, body = {}) {
    return fetch(`${baseUrl}${urlPath}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
    });
}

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
    const response = await post('/api/tags/delete', mergeInto === undefined ? { id } : { id, mergeInto });
    expect(response.status).toBe(200);
    return response.json();
}

async function listedTagIds() {
    return (await storedTagDefinitions(user.store.lib)).map(t => t.id).sort();
}

async function tagsFor(names) {
    return things.named(await (await post('/api/tags/for', { ids: names.map(name => String(things.id(name))) })).json());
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

describe('POST /api/tags/delete', () => {
    test('returns the merge target and its definition', async () => {
        await seedLibrary();
        expect(await deleteTag('x', 'y')).toMatchObject({ result: 'ok', rejected: [], mergedInto: 'y', target: { id: 'y', name: 'name-y' } });
        expect(await deleteTag('d')).toEqual({ result: 'ok', rejected: [], mergedInto: null, target: null });
    });

    test('rejects an invalid merge target without writing', async () => {
        await seedLibrary();
        await deleteTag('d');
        const before = (await (await post('/api/tags/manifest')).json()).changesSeq;

        expect(await deleteTag('x', 'nope')).toEqual({ result: 'ok', rejected: [{ id: 'nope', reason: 'missing' }], mergedInto: null, target: null });
        expect(await deleteTag('z', 'z')).toEqual({ result: 'ok', rejected: [{ id: 'z', reason: 'same' }], mergedInto: null, target: null });
        expect(await deleteTag('x', 'd')).toEqual({ result: 'ok', rejected: [{ id: 'd', reason: 'deleted' }], mergedInto: null, target: null });

        expect((await (await post('/api/tags/manifest')).json()).changesSeq).toBe(before);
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
        expect(await deleteTag('x', 'z')).toEqual({ result: 'ok', rejected: [{ id: 'x', reason: 'deleted' }], mergedInto: null, target: null });
        expect(await tagsFor(['c1'])).toEqual({ c1: ['y'] });
    });

    test('writes nothing for an unknown id', async () => {
        await seedLibrary();
        const before = (await (await post('/api/tags/manifest')).json()).changesSeq;
        expect(await deleteTag('ghost', 'y')).toEqual({ result: 'ok', rejected: [{ id: 'ghost', reason: 'missing' }], mergedInto: null, target: null });
        expect((await (await post('/api/tags/manifest')).json()).changesSeq).toBe(before);
    });

    test('400s for a non-string mergeInto', async () => {
        await seedLibrary();
        const response = await post('/api/tags/delete', { id: 'x', mergeInto: 5 });
        expect(response.status).toBe(400);
    });
});

describe('entity tag lists', () => {
    test('resolves x to y once in /for', async () => {
        await seedLibrary();
        await deleteTag('x', 'y');
        await deleteTag('d');
        expect(await tagsFor(['c1', 'c2', 'c3', 'c4', 'c5', 'g1', 'g2'])).toEqual({
            'c1': ['y'], c2: ['y'], c3: ['y'], c4: ['z'], c5: [], g1: ['y'], g2: ['z'],
        });
    });

    test('hashes rows from the resolved tag list', async () => {
        await seedLibrary();
        await deleteTag('x', 'y');
        for (const sort of [{}, { sortField: 'random', seed: 3 }]) {
            const { hashRows } = await user.store.lib.query({ ...everything, ...sort, includeRows: false, includeHashes: true });
            const [merged, own] = ['c1', 'c3'].map(name => hashRows.find(r => r.id === String(things.id(name))));
            expect(merged.tagIdsHash).toBe(own.tagIdsHash);
        }
    });

    test('resolves a merged id through merge chains', async () => {
        await seedLibrary();
        await deleteTag('x', 'y');
        await deleteTag('y', 'z');
        await deleteTag('d');
        const tagLookup = await (await post('/api/tags/by-ids', { ids: ['x', 'd'] })).json();
        expect(tagLookup.merged).toEqual({ x: 'z' });
        expect(tagLookup.deletedIds).toEqual(['d']);
        expect(tagLookup.tags.map(tag => tag.id)).toEqual(['z']);
        expect(tagLookup.tags.every(tag => typeof tag.name === 'string')).toBe(true);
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
        expect((await (await post('/api/tags/unused-count')).json()).count).toBe(1);
        const pruned = await (await post('/api/tags/prune', { limit: 10 })).json();
        expect(pruned.deleted).toEqual(['u']);
        expect(await listedTagIds()).toEqual(['y']);
    });
});

describe('writes naming a deleted tag', () => {

    test('removes nothing when unassigning x', async () => {
        await seedLibrary();
        await deleteTag('x', 'y');
        expect(await user.store.lib.tags.unassign(things.id('c2'), 'x')).toBe('deleted');
        const routed = await post('/api/tags/unassign', { id: String(things.id('c1')), tagId: 'x' });
        expect(await routed.json()).toEqual({ result: 'ok', rejected: [{ id: 'x', reason: 'deleted' }] });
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

describe('POST /api/tags/create and /api/tags/edit', () => {
    test('400s for bad input without writing', async () => {
        await saveTags(['a']);
        const cases = [
            ['/api/tags/create', {}],
            ['/api/tags/create', { tag: null }],
            ['/api/tags/create', { tag: 'a' }],
            ['/api/tags/create', { tag: { name: 'no id' } }],
            ['/api/tags/create', { tag: { id: '' } }],
            ['/api/tags/create', { tag: { id: 5 } }],
            ['/api/tags/edit', { patch: { name: 'n' } }],
            ['/api/tags/edit', { id: '', patch: { name: 'n' } }],
            ['/api/tags/edit', { id: 5, patch: { name: 'n' } }],
            ['/api/tags/edit', { id: 'a' }],
            ['/api/tags/edit', { id: 'a', patch: null }],
            ['/api/tags/edit', { id: 'a', patch: ['n'] }],
            ['/api/tags/edit', { id: 'a', patch: 'n' }],
            ['/api/tags/edit', { id: 'a', patch: { id: 'b', name: 'n' } }],
        ];
        for (const [url, body] of cases) {
            const response = await post(url, body);
            expect({ url, body, status: response.status }).toEqual({ url, body, status: 400 });
        }
        expect((await storedTagDefinitions(user.store.lib)).map(({ id, name }) => ({ id, name }))).toEqual([{ id: 'a', name: 'name-a' }]);
    });

    test('returns { result, refused } from create', async () => {
        await saveTags(['m']);
        await deleteTag('m');
        jest.spyOn(console, 'warn').mockImplementation(() => {});
        const created = await post('/api/tags/create', { tag: { id: 'n', name: 'New' } });
        expect(created.status).toBe(200);
        expect(await created.json()).toEqual({ result: 'ok', rejected: [], tag: { id: 'n', name: 'New', sort_order: 1, thing: A_THING }, nameStyles: EMPTY_NAME_STYLES });
        expect(await (await post('/api/tags/create', { tag: { id: 'n', name: 'Again' } })).json()).toEqual({ result: 'ok', rejected: [{ id: 'n', reason: 'exists' }] });
        expect(await (await post('/api/tags/create', { tag: { id: 'm', name: 'Back' } })).json()).toEqual({ result: 'ok', rejected: [{ id: 'm', reason: 'deleted' }] });
        expect((await storedTagDefinitions(user.store.lib)).find(t => t.id === 'n')).toEqual({ id: 'n', name: 'New', sort_order: 1, thing: A_THING });
    });

    test('returns { result, refused } from edit', async () => {
        await saveTags(['a', 'm']);
        await deleteTag('m');
        jest.spyOn(console, 'warn').mockImplementation(() => {});
        const edited = await post('/api/tags/edit', { id: 'a', patch: { id: 'a', color: 'red' } });
        expect(edited.status).toBe(200);
        expect(await edited.json()).toEqual({ result: 'ok', rejected: [] });
        expect(await (await post('/api/tags/edit', { id: 'ghost', patch: { name: 'G' } })).json()).toEqual({ result: 'ok', rejected: [{ id: 'ghost', reason: 'missing' }] });
        expect(await (await post('/api/tags/edit', { id: 'm', patch: { name: 'M' } })).json()).toEqual({ result: 'ok', rejected: [{ id: 'm', reason: 'deleted' }] });
        expect((await storedTagDefinitions(user.store.lib)).find(t => t.id === 'a')).toEqual({ id: 'a', name: 'name-a', sort_order: 1, thing: A_THING });
        expect(await storedTagNameStyle(user.store.lib, 'a')).toEqual({ rest: [{ property: 'background-color', value: 'red' }] });
        expect((await storedTagDefinitions(user.store.lib)).find(t => t.id === 'ghost')).toBeUndefined();
    });
});
