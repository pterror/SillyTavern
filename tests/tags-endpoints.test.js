import { describe, test, expect, beforeAll, afterAll, beforeEach, afterEach } from '@jest/globals';

/** @type {import('express').Router} */
let router;
/** @type {Awaited<ReturnType<typeof import('./converted-user.fixture.js').emptyUser>>} */
let user;
/** @type {typeof import('./converted-user.fixture.js')} */
let fixture;
/** @type {import('node:http').Server} */
let server;
let baseUrl;
/** @type {import('../src/users.js').UserDirectoryList} */
let directories;

beforeAll(async () => {

    fixture = await import('./converted-user.fixture.js');
    ({ router } = await import('../src/endpoints/tags.js'));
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
    user = await fixture.emptyUser('st-tags-endpoints-test-');
    directories = user.directories;
    globalThis.DATA_ROOT = user.dataRoot;
});

afterEach(() => user.close());

/** @param {{ id: string, name: string }[]} tags */
async function saveTags(tags) {
    for (const tag of tags) await user.store.lib.tags.create(tag);
}

async function postJson(urlPath, body) {
    return fetch(`${baseUrl}${urlPath}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
    });
}

async function seedCharacter(avatar) {
    const cardJson = JSON.stringify({
        name: avatar.replace(/\.png$/, ''),
        data: { name: avatar.replace(/\.png$/, ''), tags: [], creator: '', character_version: '', creator_notes: '', extensions: { fav: false, world: '' } },
    });
    await user.store.lib.writeCard(directories, avatar, cardJson);
}

describe('POST /api/tags/for', () => {
    test('returns {} for an empty ids array', async () => {
        const response = await postJson('/api/tags/for', { ids: [] });
        expect(response.status).toBe(200);
        expect(await response.json()).toEqual({});
    });

    test('returns the assigned tag ids, or [] for an untagged id', async () => {
        await seedCharacter('Alice.png');
        await seedCharacter('Bob.png');
        await postJson('/api/tags/assign', { id: 'Alice.png', tagId: 'tag1' });

        const response = await postJson('/api/tags/for', { ids: ['Alice.png', 'Bob.png', 'Ghost.png'] });
        expect(response.status).toBe(200);
        const body = await response.json();
        expect(body).toEqual({ 'Alice.png': ['tag1'], 'Bob.png': [], 'Ghost.png': [] });
    });

    test('400s when ids is missing or not an array of strings', async () => {
        expect((await postJson('/api/tags/for', {})).status).toBe(400);
        expect((await postJson('/api/tags/for', { ids: 'nope' })).status).toBe(400);
        expect((await postJson('/api/tags/for', { ids: [123] })).status).toBe(400);
    });

});

describe('POST /api/tags/by-ids', () => {
    const idsOf = count => Array.from({ length: count }, (_, i) => `tag${i}`);

    test('returns 500 distinct ids', async () => {
        await saveTags([{ id: 'tag0', name: 'Funny' }, { id: 'tag499', name: 'Serious' }]);
        const response = await postJson('/api/tags/by-ids', { ids: idsOf(500) });
        expect(response.status).toBe(200);
        const { tags } = await response.json();
        expect(tags.map(tag => tag.id).sort()).toEqual(['tag0', 'tag499']);
    });

    test('400s above 500 distinct ids', async () => {
        const response = await postJson('/api/tags/by-ids', { ids: idsOf(501) });
        expect(response.status).toBe(400);
        expect(await response.json()).toEqual({ error: 'at most 500 distinct ids per request' });
    });

    test('counts a repeated id once', async () => {
        const response = await postJson('/api/tags/by-ids', { ids: [...idsOf(500), 'tag0', 'tag499', 'tag0'] });
        expect(response.status).toBe(200);
    });

    test('lists unknown and deleted ids as gone', async () => {
        await saveTags([{ id: 'kept', name: 'Kept' }, { id: 'deleted', name: 'Deleted' }]);
        await user.store.lib.tags.delete('deleted', null);

        const body = await (await postJson('/api/tags/by-ids', { ids: ['kept', 'deleted', 'never'] })).json();
        expect(body.tags.map(tag => tag.id)).toEqual(['kept']);
        expect(body.deletedIds.sort()).toEqual(['deleted', 'never']);
    });

    test('lists known definitions as unchanged', async () => {
        const { contentHashOf } = await import('../public/scripts/hash-utils.js');
        await saveTags([{ id: 'same', name: 'Same' }, { id: 'edited', name: 'Edited' }]);
        const stored = (await user.store.lib.tags.byIds(['same', 'edited'])).tags;
        const [same, edited] = ['same', 'edited'].map(id => stored.find(tag => tag.id === id));
        const known = { same: contentHashOf(same), edited: contentHashOf({ ...edited, name: 'Old name' }) };

        const body = await (await postJson('/api/tags/by-ids', { ids: ['same', 'edited', 'never'], known })).json();
        expect(body.tags).toEqual([edited]);
        expect(body.unchanged).toEqual(['same']);
        expect(body.deletedIds).toEqual(['never']);
    });

    test('400s when known is not an object', async () => {
        expect((await postJson('/api/tags/by-ids', { ids: ['a'], known: ['a'] })).status).toBe(400);
        expect((await postJson('/api/tags/by-ids', { ids: ['a'], known: null })).status).toBe(400);
    });
});

describe('POST /api/tags/assign and /api/tags/unassign', () => {
    test('round-trips assign and unassign through /for', async () => {
        await seedCharacter('Alice.png');

        const assignResponse = await postJson('/api/tags/assign', { id: 'Alice.png', tagId: 'tag1' });
        expect(assignResponse.status).toBe(200);
        expect(await assignResponse.json()).toEqual({ result: 'ok', assigned: 'tag1', reason: null, defined: false });

        let forResponse = await postJson('/api/tags/for', { ids: ['Alice.png'] });
        expect((await forResponse.json())['Alice.png']).toEqual(['tag1']);

        const unassignResponse = await postJson('/api/tags/unassign', { id: 'Alice.png', tagId: 'tag1' });
        expect(unassignResponse.status).toBe(200);

        forResponse = await postJson('/api/tags/for', { ids: ['Alice.png'] });
        expect((await forResponse.json())['Alice.png']).toEqual([]);
    });

    test('ignores unassign for an unknown character', async () => {
        const response = await postJson('/api/tags/unassign', { id: 'NoSuchCharacter.png', tagId: 'tag1' });
        expect(response.status).toBe(200);
    });

    test('400s on a missing/empty id or tagId', async () => {
        expect((await postJson('/api/tags/assign', { id: '', tagId: 'tag1' })).status).toBe(400);
        expect((await postJson('/api/tags/assign', { id: 'Alice.png' })).status).toBe(400);
        expect((await postJson('/api/tags/unassign', { tagId: 'tag1' })).status).toBe(400);
    });
});

describe('tag usage counts', () => {

});

describe('POST /api/tags/get, /digest, /bucket', () => {
});

describe('POST /api/tags/manifest', () => {
});
