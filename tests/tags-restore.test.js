import { describe, test, expect, beforeAll, afterAll, beforeEach, afterEach } from 'bun:test';
import path from 'node:path';
import { NamedThings, A_THING, storedTagDefinitions, storedTagNameStyle } from './tag-store-reads.js';

/** @type {Awaited<ReturnType<typeof import('./converted-user.fixture.js').emptyUser>>} */
let user;
/** @type {NamedThings} */
let things;
/** @type {typeof import('./converted-user.fixture.js')} */
let fixture;
/** @type {import('node:http').Server} */
let server;
let baseUrl;

/** @type {import('../src/users.js').UserDirectoryList} */
let directories;

beforeAll(async () => {

    fixture = await import('./converted-user.fixture.js');
    const { router: tagsRouter } = await import('../src/endpoints/tags.js');

    const express = (await import('express')).default;
    const app = express();
    app.use(express.json({ limit: '10mb' }));
    app.use((req, res, next) => {
        req.user = { directories, profile: { handle: `test-user-${path.basename(directories.root)}` } };
        next();
    });
    app.use('/api/tags', tagsRouter);
    server = app.listen(0, '127.0.0.1');
    await new Promise(resolve => server.once('listening', resolve));
    baseUrl = `http://127.0.0.1:${server.address().port}`;
});

afterAll(() => new Promise(resolve => server.close(resolve)));

beforeEach(async () => {
    things = new NamedThings();
    user = await fixture.emptyUser('st-tags-restore-test-');
    directories = user.directories;
    globalThis.DATA_ROOT = user.dataRoot;
});

afterEach(() => user.close());

/** @returns {Promise<{ status: number, body: any }>} */
async function post(urlPath, body) {
    const response = await fetch(`${baseUrl}${urlPath}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
    });
    const text = await response.text();
    let parsed = null;
    try { parsed = JSON.parse(text); } catch { /* not JSON */ }
    return { status: response.status, body: parsed };
}

/** @param {string} avatar */
function cardJson(avatar) {
    const name = avatar.replace(/\.png$/, '');
    return JSON.stringify({
        name,
        data: { name, tags: [], creator: '', character_version: '', creator_notes: '', extensions: { fav: false, world: '' } },
    });
}

/** @param {string} avatar */
async function seedCharacter(avatar) {
    things.set(avatar, (await user.store.lib.writeCard({ avatar }, cardJson(avatar))).id);
}

/** @param {string} name */
async function seedHistory(name) {
    things.set(name, await fixture.writeHistory(user.store.lib, { name }));
}

/** @param {object[]} tags */
async function seedTags(tags) {
    for (const tag of tags) {
        expect((await user.store.lib.tags.create({ ...tag })).rejected).toEqual([]);
    }
}

/**
 * @param {{ tags?: unknown[], tag_map?: Record<string, unknown>, overwrite?: boolean }} backup
 */
async function restore({ tags = [], tag_map = {}, overwrite = false }) {
    const { status, body } = await post('/api/tags/restore', { tags, tagMap: tag_map, overwrite });
    expect(status).toBe(200);
    return body;
}

/** @param {string[]} names */
async function tagsFor(names) {
    return things.named((await post('/api/tags/for', { ids: names.map(name => String(things.id(name))) })).body);
}

/**
 * @param {string} id
 * @returns {Promise<any>}
 */
async function storedTag(id) {
    return (await post('/api/tags/by-ids', { ids: [id] })).body.tags.find(tag => tag.id === id);
}

/** @param {string} id */
const nameStyleOf = id => storedTagNameStyle(user.store.lib, id);

/** @returns {Promise<string[]>} */
async function storedTagIds() {
    return (await storedTagDefinitions(user.store.lib)).map(tag => tag.id).sort();
}

const NOTHING_LEFT_OUT = {
    createdTagIds: [], updatedTagIds: [], invalidTags: [], keptTags: [], namesTaken: [], unreadableTags: [],
    invalidKeys: [], missingKeys: [], undefinedTagIds: [], deletedTagIds: [], failedKeys: [],
};

describe('POST /api/tags/restore assignments', () => {
    beforeEach(async () => {
        await seedTags([{ id: 'a', name: 'Alpha', sort_order: 1 }, { id: 'b', name: 'Beta', sort_order: 2 }]);
    });

    test('adds the backup tags to a character', async () => {
        await seedCharacter('Bob.png');
        await user.store.lib.tags.assign(things.id('Bob.png'), 'a');

        expect(await restore({ tag_map: { 'Bob.png': ['b'] } })).toEqual(NOTHING_LEFT_OUT);

        expect(await tagsFor(['Bob.png'])).toEqual({ 'Bob.png': ['a', 'b'] });
        const page = await user.store.lib.query({ ids: [things.id('Bob.png')], includeRows: true, limit: 1 });
        expect(/** @type {any} */ (page.rows)[0].item.tag_ids).toEqual(['a', 'b']);
    });

    test('adds the backup tags to a history', async () => {
        await seedHistory('Trio');
        await user.store.lib.tags.assign(things.id('Trio'), 'a');

        expect(await restore({ tag_map: { [`history-${things.id('Trio')}`]: ['b'] } })).toEqual(NOTHING_LEFT_OUT);

        expect(await tagsFor(['Trio'])).toEqual({ Trio: ['a', 'b'] });
    });

    test('leaves entities the backup omits unchanged', async () => {
        await seedCharacter('Bob.png');
        await seedCharacter('Carol.png');
        await user.store.lib.tags.assign(things.id('Carol.png'), 'a');

        await restore({ tag_map: { 'Bob.png': ['b'] } });

        expect(await tagsFor(['Carol.png'])).toEqual({ 'Carol.png': ['a'] });
    });

    test('skips a character that already has every tag', async () => {
        await seedCharacter('Bob.png');
        await user.store.lib.tags.assign(things.id('Bob.png'), 'a');
        const before = await user.store.lib.changesEnd();

        expect(await restore({ tag_map: { 'Bob.png': ['a'] } })).toEqual(NOTHING_LEFT_OUT);

        expect(await user.store.lib.changesEnd()).toBe(before);
    });

    test('lists unknown entity keys and writes the rest', async () => {
        await seedCharacter('Bob.png');

        const result = await restore({ tag_map: { 'Gone.png': ['a'], 'no-such-group': ['a'], 'Bob.png': ['a'] } });

        expect(result.missingKeys.sort()).toEqual(['Gone.png', 'no-such-group']);
        expect(await tagsFor(['Bob.png'])).toEqual({ 'Bob.png': ['a'] });
    });

    test('lists invalid tag ids without assigning them', async () => {
        await seedCharacter('Bob.png');
        await seedCharacter('Carol.png');

        const result = await restore({ tag_map: { 'Bob.png': ['a', 'nope', 7, ''], 'Carol.png': 'a' } });

        expect(result).toEqual({
            ...NOTHING_LEFT_OUT,
            undefinedTagIds: [{ key: 'Bob.png', tagIds: ['nope', 7, ''] }],
            invalidKeys: [{ key: 'Carol.png', value: '"a"' }],
        });
        expect(await tagsFor(['Bob.png', 'Carol.png'])).toEqual({ 'Bob.png': ['a'], 'Carol.png': [] });
    });

    test('assigns an undefined deleted tag to its merge target', async () => {
        await seedTags([{ id: 'merged', name: 'Merged' }, { id: 'gone', name: 'Gone' }]);
        await user.store.lib.tags.delete('merged', 'a');
        await user.store.lib.tags.delete('gone');
        await seedCharacter('Bob.png');

        const result = await restore({ tag_map: { 'Bob.png': ['merged', 'gone'] } });

        expect(result).toEqual({ ...NOTHING_LEFT_OUT, deletedTagIds: [{ key: 'Bob.png', tagIds: ['gone'] }] });
        expect(await tagsFor(['Bob.png'])).toEqual({ 'Bob.png': ['a'] });
    });

    test('writes a batch-imported character', async () => {
        user.store.lib.beginBatch();
        try {
            await seedCharacter('Bob.png');

            expect(await restore({ tag_map: { 'Bob.png': ['a'] } })).toEqual(NOTHING_LEFT_OUT);

            expect(await tagsFor(['Bob.png'])).toEqual({ 'Bob.png': ['a'] });
        } finally {
            user.store.lib.endBatch();
        }
        expect(await tagsFor(['Bob.png'])).toEqual({ 'Bob.png': ['a'] });
    });
});

describe('POST /api/tags/restore definitions', () => {
    test('creates a missing tag with its assignments', async () => {
        await seedCharacter('Bob.png');
        const tag = { id: 'new', name: 'New', color: '#123456', folder_type: 'OPEN', sort_order: 5 };

        const result = await restore({ tags: [tag], tag_map: { 'Bob.png': ['new'] } });

        expect(result).toEqual({ ...NOTHING_LEFT_OUT, createdTagIds: ['new'] });
        expect(await storedTag('new')).toEqual({ id: 'new', name: 'New', folder_type: 'OPEN', sort_order: 5, thing: A_THING });
        expect(await nameStyleOf('new')).toEqual({ rest: [{ property: 'background-color', value: '#123456' }] });
        expect(await tagsFor(['Bob.png'])).toEqual({ 'Bob.png': ['new'] });
    });

    test('places an unordered created tag after ordered tags', async () => {
        await seedTags([{ id: 'a', name: 'Alpha', sort_order: 40 }]);

        await restore({ tags: [{ id: 'z', name: 'Zed' }, { id: 'm', name: 'Mid' }, { id: 'o', name: 'Ordered', sort_order: 50 }] });

        expect((await storedTag('m')).sort_order).toBe(51);
        expect((await storedTag('z')).sort_order).toBe(52);
    });

    test('leaves a same-id tag under Keep Existing', async () => {
        await seedTags([{ id: 'a', name: 'Alpha', color: 'red', sort_order: 1 }]);

        const result = await restore({ tags: [{ id: 'a', name: 'Renamed', color: 'blue', sort_order: 9 }] });

        expect(result).toEqual({ ...NOTHING_LEFT_OUT, keptTags: [{ id: 'a', name: 'Renamed', existingId: 'a' }] });
        expect(await storedTag('a')).toEqual({ id: 'a', name: 'Alpha', sort_order: 1, thing: A_THING });
        expect(await nameStyleOf('a')).toEqual({ rest: [{ property: 'background-color', value: 'red' }] });
    });

    test('gives a same-name tag the backup assignments under Keep Existing', async () => {
        await seedTags([{ id: 'a', name: 'Fantasy', color: 'red', sort_order: 1 }]);
        await seedCharacter('Bob.png');

        const result = await restore({ tags: [{ id: 'other', name: 'fántasy', color: 'blue' }], tag_map: { 'Bob.png': ['other'] } });

        expect(result).toEqual({ ...NOTHING_LEFT_OUT, keptTags: [{ id: 'other', name: 'fántasy', existingId: 'a' }] });
        expect(await storedTagIds()).toEqual(['a']);
        expect(await nameStyleOf('a')).toEqual({ rest: [{ property: 'background-color', value: 'red' }] });
        expect(await tagsFor(['Bob.png'])).toEqual({ 'Bob.png': ['a'] });
    });

    test('merges backup fields into a same-id tag under Overwrite', async () => {
        await seedTags([{ id: 'a', name: 'Alpha', color: 'red', color2: 'white', sort_order: 1 }]);

        const result = await restore({ tags: [{ id: 'a', name: 'Renamed', color: 'blue', sort_order: 1 }], overwrite: true });

        expect(result).toEqual({ ...NOTHING_LEFT_OUT, updatedTagIds: ['a'] });
        expect(await storedTag('a')).toEqual({ id: 'a', name: 'Renamed', sort_order: 1, thing: A_THING });
        expect(await nameStyleOf('a')).toEqual({ rest: [{ property: 'color', value: 'white' }, { property: 'background-color', value: 'blue' }] });
    });

    test('updates a same-name tag in place under Overwrite', async () => {
        await seedTags([{ id: 'a', name: 'Fantasy', color: 'red', sort_order: 1 }]);
        await seedCharacter('Bob.png');
        await seedCharacter('Carol.png');
        await user.store.lib.tags.assign(things.id('Carol.png'), 'a');

        const result = await restore({
            tags: [{ id: 'other', name: 'FANTASY', color: 'blue', sort_order: 1 }],
            tag_map: { 'Bob.png': ['other'] },
            overwrite: true,
        });

        expect(result).toEqual({ ...NOTHING_LEFT_OUT, updatedTagIds: ['a'] });
        expect(await storedTagIds()).toEqual(['a']);
        expect(await storedTag('a')).toEqual({ id: 'a', name: 'FANTASY', sort_order: 1, thing: A_THING });
        expect(await nameStyleOf('a')).toEqual({ rest: [{ property: 'background-color', value: 'blue' }] });
        expect(await tagsFor(['Bob.png', 'Carol.png'])).toEqual({ 'Bob.png': ['a'], 'Carol.png': ['a'] });
    });

    test('keeps a name another tag has under Overwrite', async () => {
        await seedTags([{ id: 'a', name: 'Alpha', color: 'red', sort_order: 1 }, { id: 'b', name: 'Beta', sort_order: 2 }]);

        const result = await restore({ tags: [{ id: 'a', name: 'beta', color: 'blue', sort_order: 1 }], overwrite: true });

        expect(result).toEqual({ ...NOTHING_LEFT_OUT, updatedTagIds: ['a'], namesTaken: [{ id: 'a', name: 'beta' }] });
        expect(await storedTag('a')).toEqual({ id: 'a', name: 'Alpha', sort_order: 1, thing: A_THING });
        expect(await nameStyleOf('a')).toEqual({ rest: [{ property: 'background-color', value: 'blue' }] });
    });

    test('skips an unchanged tag under Overwrite', async () => {
        const tag = { id: 'a', name: 'Alpha', color: 'red', sort_order: 1 };
        await seedTags([tag]);
        const before = await user.store.lib.tags.changesSeq();

        expect(await restore({ tags: [tag], overwrite: true })).toEqual(NOTHING_LEFT_OUT);

        expect(await user.store.lib.tags.changesSeq()).toBe(before);
    });

    test('recreates a deleted tag under a new id', async () => {
        await seedTags([{ id: 'target', name: 'Target', sort_order: 1 }, { id: 'gone', name: 'Gone', sort_order: 2 }, { id: 'merged', name: 'Merged', sort_order: 3 }]);
        await user.store.lib.tags.delete('gone');
        await user.store.lib.tags.delete('merged', 'target');
        await seedCharacter('Bob.png');

        const result = await restore({
            tags: [{ id: 'gone', name: 'Gone', color: 'red', sort_order: 2 }, { id: 'merged', name: 'Merged', sort_order: 3 }],
            tag_map: { 'Bob.png': ['gone', 'merged'] },
        });

        expect(result.createdTagIds).toHaveLength(2);
        expect(result.createdTagIds).not.toContain('gone');
        expect(result.createdTagIds).not.toContain('merged');
        expect({ ...result, createdTagIds: [] }).toEqual(NOTHING_LEFT_OUT);
        const [deletedId, mergedId] = result.createdTagIds;
        expect(await storedTag(deletedId)).toEqual({ id: deletedId, name: 'Gone', sort_order: 2, thing: A_THING });
        expect(await nameStyleOf(deletedId)).toEqual({ rest: [{ property: 'background-color', value: 'red' }] });
        expect((await storedTag(mergedId)).name).toBe('Merged');
        expect((await tagsFor(['Bob.png']))['Bob.png'].sort()).toEqual([deletedId, mergedId].sort());
    });

    test('lists invalid entries and restores the rest', async () => {

        const result = await restore({ tags: [null, 'x', { id: 'no-name' }, { name: 'No id' }, { id: 'ok', name: 'Ok', sort_order: 1 }] });

        expect(result).toEqual({
            ...NOTHING_LEFT_OUT,
            createdTagIds: ['ok'],
            invalidTags: ['null', '"x"', '{"id":"no-name"}', '{"name":"No id"}'],
        });
    });

    test.each([
        ['no tags', { tagMap: {}, overwrite: false }],
        ['tags that are not a list', { tags: {}, tagMap: {}, overwrite: false }],
        ['no tagMap', { tags: [], overwrite: false }],
        ['a tagMap that is a list', { tags: [], tagMap: [], overwrite: false }],
        ['no overwrite', { tags: [], tagMap: {} }],
    ])('400s for %s', async (_name, body) => {
        expect((await post('/api/tags/restore', body)).status).toBe(400);
    });
});
