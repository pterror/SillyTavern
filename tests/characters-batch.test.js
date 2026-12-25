import { describe, test, expect, beforeAll, afterAll, beforeEach, afterEach } from 'bun:test';

/** @type {Awaited<ReturnType<typeof import('./converted-user.fixture.js').emptyUser>>} */
let user;
/** @type {typeof import('./converted-user.fixture.js')} */
let fixture;
/** @type {import('node:http').Server} */
let server;
let baseUrl;

beforeAll(async () => {
    fixture = await import('./converted-user.fixture.js');
    const { router } = await import('../src/endpoints/characters.js');
    const express = (await import('express')).default;
    const app = express();
    app.use(express.json());
    app.use((req, res, next) => {
        req.user = user.user;
        next();
    });
    app.use('/api/characters', router);
    server = app.listen(0, '127.0.0.1');
    await new Promise(resolve => server.once('listening', resolve));
    baseUrl = `http://127.0.0.1:${server.address().port}`;
});

afterAll(() => new Promise(resolve => server.close(resolve)));

beforeEach(async () => {
    user = await fixture.emptyUser('st-characters-batch-test-');
    globalThis.DATA_ROOT = user.dataRoot;
});

afterEach(() => user.close());

async function postJson(urlPath, body) {
    return fetch(`${baseUrl}${urlPath}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
    });
}

/**
 * @param {string} avatar
 * @param {string} [description]
 */
async function seedCharacter(avatar, description = 'd') {
    const name = avatar.replace(/\.png$/, '');
    return (await user.store.lib.writeCard({ avatar }, JSON.stringify({ name, data: { name, description, extensions: {} } }))).id;
}

describe('POST /api/characters/batch', () => {
    test('returns an empty array for no ids', async () => {
        const response = await postJson('/api/characters/batch', { ids: [] });
        expect(response.status).toBe(200);
        expect(await response.json()).toEqual([]);
    });

    test.each(['Alice.png', 123, '-1'])('rejects %p, which is no id', async id => {
        expect((await postJson('/api/characters/batch', { ids: [id] })).status).toBe(400);
    });

    test('omits an id without a character', async () => {
        const alice = await seedCharacter('Alice.png');
        const response = await postJson('/api/characters/batch', { ids: ['99999', String(alice)] });
        expect(response.status).toBe(200);
        expect((await response.json()).map(({ type, item }) => [type, item.avatar])).toEqual([['character', 'Alice.png']]);
    });
});
