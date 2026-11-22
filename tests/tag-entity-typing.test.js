import { describe, test, expect, beforeAll, afterAll, beforeEach, afterEach } from '@jest/globals';

/** @type {Awaited<ReturnType<typeof import('./converted-user.fixture.js').emptyUser>>} */
let user;
/** @type {typeof import('./converted-user.fixture.js')} */
let fixture;
/** @type {typeof import('../src/library-codes.js').TYPE} */
let TYPE;
/** @type {import('node:http').Server} */
let server;
let baseUrl;

/** @type {import('../src/users.js').UserDirectoryList} */
let directories;

beforeAll(async () => {

    fixture = await import('./converted-user.fixture.js');
    ({ TYPE } = await import('../src/library-codes.js'));
    const { router: tagsRouter } = await import('../src/endpoints/tags.js');
    const { router: groupsRouter } = await import('../src/endpoints/groups.js');

    const express = (await import('express')).default;
    const app = express();
    app.use(express.json({ limit: '10mb' }));
    app.use((req, res, next) => {
        req.user = user.user;
        next();
    });
    app.use('/api/tags', tagsRouter);
    app.use('/api/groups', groupsRouter);
    server = app.listen(0, '127.0.0.1');
    await new Promise(resolve => server.once('listening', resolve));
    baseUrl = `http://127.0.0.1:${server.address().port}`;
});

afterAll(() => new Promise(resolve => server.close(resolve)));

beforeEach(async () => {
    user = await fixture.emptyUser('st-tag-entity-typing-test-');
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
async function seedCharacter(avatar) {
    const name = avatar.replace(/\.png$/, '');
    const cardJson = JSON.stringify({
        name,
        data: { name, tags: [], creator: '', character_version: '', creator_notes: '', extensions: { fav: false, world: '' } },
    });
    await user.store.lib.writeCard(directories, avatar, cardJson);
}

/** @param {string} id */
async function seedGroup(id) {
    await user.store.lib.writeGroup({ id, name: `Group ${id}`, members: [], fav: false });
}

/** @param {string} id */
async function groupTagIds(id) {
    return /** @type {any} */ ((await user.store.lib.groups([id]))[0])?.tag_ids ?? [];
}

async function seedCollision() {
    await seedCharacter('Alice.png');
    await seedGroup('Alice.png');
    expect((await post('/api/tags/assign', { id: 'Alice.png', tagId: 'char-tag' })).status).toBe(200);
    await user.store.lib.writeTag({ id: 'group-tag', name: 'group-tag' });
    await user.store.lib.assignTag(TYPE.group, 'Alice.png', 'group-tag', true);
}

describe('group with a .png id', () => {
    test('returns only the character tags from /api/tags/for', async () => {
        await seedCollision();
        const { status, body } = await post('/api/tags/for', { ids: ['Alice.png'] });
        expect(status).toBe(200);
        expect(body).toEqual({ 'Alice.png': ['char-tag'] });
    });

    test('serves the group with its own tags from /api/groups/batch', async () => {
        await seedCollision();
        const { status, body } = await post('/api/groups/batch', { ids: ['Alice.png'] });
        expect(status).toBe(200);
        expect(body.map(g => [g.id, g.tag_ids])).toEqual([['Alice.png', ['group-tag']]]);
    });

    test('matches the group and the character by their own tags', async () => {
        await seedCollision();
        const ids = async (tag) => (await user.store.lib.query({ tags: { include: [tag] }, includeTotal: true })).rows.map(r => `${r.type}:${r.id}`);
        expect(await ids('group-tag')).toEqual(['group:Alice.png']);
        expect(await ids('char-tag')).toEqual(['character:Alice.png']);
    });

    test('gives the group its own tag hash in hash mode', async () => {
        await seedCollision();
        const { groupDigestTagIdsHash } = await import('../public/scripts/hash-utils.js');
        const result = await user.store.lib.query({ includeRows: false, includeTotal: false, includeHashes: true });
        const groupRow = result.hashRows.find(r => r.isGroup && r.id === 'Alice.png');
        expect(groupRow.tagIdsHash).toBe(groupDigestTagIdsHash({ tag_ids: ['group-tag'] }) >>> 0);
    });

    test('keeps the group assignment on /api/tags/unassign', async () => {
        await seedCollision();
        expect((await post('/api/tags/unassign', { id: 'Alice.png', tagId: 'group-tag' })).status).toBe(200);
        expect(await groupTagIds('Alice.png')).toEqual(['group-tag']);
    });

    test('returns 404 from /api/tags/assign without a character row', async () => {
        await seedGroup('Bob.png');
        const { status } = await post('/api/tags/assign', { id: 'Bob.png', tagId: 'tag1' });
        expect(status).toBe(404);
        expect(await groupTagIds('Bob.png')).toEqual([]);
    });

    test('returns 404 from /api/tags/copy without a character row', async () => {
        await seedCharacter('Alice.png');
        await seedGroup('Bob.png');
        expect((await post('/api/tags/assign', { id: 'Alice.png', tagId: 'tag1' })).status).toBe(200);
        expect((await post('/api/tags/copy', { from: 'Alice.png', to: 'Bob.png' })).status).toBe(404);
        expect(await groupTagIds('Bob.png')).toEqual([]);
    });
});

describe('id without .png', () => {
    test('assigns, reads and unassigns a legacy non-digit group', async () => {
        await seedGroup('legacy-group');
        expect((await post('/api/tags/assign', { id: 'legacy-group', tagId: 'tag1' })).status).toBe(200);
        expect((await post('/api/tags/for', { ids: ['legacy-group'] })).body).toEqual({ 'legacy-group': ['tag1'] });
        expect((await post('/api/groups/batch', { ids: ['legacy-group'] })).body[0].tag_ids).toEqual(['tag1']);
        expect((await post('/api/tags/unassign', { id: 'legacy-group', tagId: 'tag1' })).status).toBe(200);
        expect((await post('/api/tags/for', { ids: ['legacy-group'] })).body).toEqual({ 'legacy-group': [] });
    });

    test('does not treat a character row without .png as a character', async () => {
        await seedCharacter('NoExtension');
        expect((await post('/api/tags/assign', { id: 'NoExtension', tagId: 'tag1' })).status).toBe(404);
        await user.store.lib.assignTag(TYPE.character, 'NoExtension', 'tag1', true);
        expect((await post('/api/tags/for', { ids: ['NoExtension'] })).body).toEqual({ NoExtension: [] });
    });
});

describe('invalid ids', () => {
    test.each(['/api/tags/assign', '/api/tags/unassign'])('rejects an empty or non-string id in %s', async (route) => {
        for (const id of ['', 123, null, ['a.png'], { id: 'a.png' }]) {
            expect((await post(route, { id, tagId: 'tag1' })).status).toBe(400);
        }
    });

    test('rejects a non-string id in /api/tags/for', async () => {
        expect((await post('/api/tags/for', { ids: [123] })).status).toBe(400);
        expect((await post('/api/tags/for', { ids: [['a']] })).status).toBe(400);
    });
});

describe('/api/tags/for id limits', () => {
    test('returns a repeated id once', async () => {
        await seedCharacter('Alice.png');
        await post('/api/tags/assign', { id: 'Alice.png', tagId: 'tag1' });
        const { status, body } = await post('/api/tags/for', { ids: Array(1200).fill('Alice.png') });
        expect(status).toBe(200);
        expect(body).toEqual({ 'Alice.png': ['tag1'] });
    });

    test('accepts 500 distinct ids', async () => {
        const ids = Array.from({ length: 500 }, (_, i) => `c${i}.png`);
        const { status, body } = await post('/api/tags/for', { ids: [...ids, ...ids] });
        expect(status).toBe(200);
        expect(Object.keys(body)).toHaveLength(500);
    });

    test('returns 400 for 501 distinct ids', async () => {
        const ids = Array.from({ length: 501 }, (_, i) => `c${i}.png`);
        expect((await post('/api/tags/for', { ids })).status).toBe(400);
    });
});

describe('/api/groups/batch id limits', () => {
    test('returns a repeated id once', async () => {
        await seedGroup('1001');
        await post('/api/tags/assign', { id: '1001', tagId: 'tag1' });
        const { status, body } = await post('/api/groups/batch', { ids: [...Array(1200).fill('1001'), 1001] });
        expect(status).toBe(200);
        expect(body.map(g => [g.id, g.tag_ids])).toEqual([['1001', ['tag1']]]);
    });

    test('accepts 500 distinct ids', async () => {
        await seedGroup('1001');
        const ids = Array.from({ length: 500 }, (_, i) => String(1001 + i));
        const { status, body } = await post('/api/groups/batch', { ids });
        expect(status).toBe(200);
        expect(body.map(g => g.id)).toEqual(['1001']);
    });

    test('returns 400 for 501 distinct ids', async () => {
        const ids = Array.from({ length: 501 }, (_, i) => String(1001 + i));
        expect((await post('/api/groups/batch', { ids })).status).toBe(400);
    });

    test('does not count skipped ids toward the cap', async () => {
        await seedGroup('1001');
        const unusable = Array.from({ length: 600 }, (_, i) => i + 0.5);
        const { status, body } = await post('/api/groups/batch', { ids: ['1001', ...unusable] });
        expect(status).toBe(200);
        expect(body.map(g => g.id)).toEqual(['1001']);
    });
});

describe('tags of many ids', () => {
    test('returns tags once for an id repeated across chunks', async () => {
        await seedGroup('1001');
        await post('/api/tags/assign', { id: '1001', tagId: 'tag1' });
        const result = await user.store.lib.tags.tagIdsFor(Array(1200).fill('1001'));
        expect(result).toEqual({ 1001: ['tag1'] });
    });
});
