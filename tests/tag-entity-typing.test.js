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
    const { router: tagsRouter } = await import('../src/endpoints/tags.js');

    const express = (await import('express')).default;
    const app = express();
    app.use(express.json({ limit: '10mb' }));
    app.use((req, res, next) => {
        req.user = user.user;
        next();
    });
    app.use('/api/tags', tagsRouter);
    server = app.listen(0, '127.0.0.1');
    await new Promise(resolve => server.once('listening', resolve));
    baseUrl = `http://127.0.0.1:${server.address().port}`;
});

afterAll(() => new Promise(resolve => server.close(resolve)));

beforeEach(async () => {
    user = await fixture.emptyUser('st-tag-entity-typing-test-');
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

/**
 * @param {string} avatar
 * @returns {Promise<string>} its id
 */
async function seedCharacter(avatar) {
    const name = avatar.replace(/\.png$/, '');
    const cardJson = JSON.stringify({
        name,
        data: { name, tags: [], creator: '', character_version: '', creator_notes: '', extensions: { fav: false, world: '' } },
    });
    return String((await user.store.lib.writeCard({ avatar }, cardJson)).id);
}

const seedHistory = () => fixture.writeHistory(user.store.lib, { name: 'Trio' });
const assign = async (/** @type {string} */ id, /** @type {string} */ tagId) => (await post('/api/tags/assign', { id, tagId })).status;
const tagsOf = async (/** @type {string} */ id) => (await post('/api/tags/for', { ids: [id] })).body[id];

describe('characters and histories', () => {
    test('each has its own tags, and lists find it by them', async () => {
        const [character, history] = [await seedCharacter('Alice.png'), await seedHistory()];
        expect([await assign(character, 'char-tag'), await assign(history, 'history-tag')]).toEqual([200, 200]);
        expect((await post('/api/tags/for', { ids: [character, history] })).body).toEqual({ [character]: ['char-tag'], [history]: ['history-tag'] });

        const listed = async (/** @type {string} */ tag) => (await user.store.lib.query({ within: { characters: true, histories: true }, tags: { include: [tag] }, includeTotal: true }))
            .rows.map((/** @type {any} */ r) => [r.type, r.id, r.item.tag_ids]);
        expect(await listed('char-tag')).toEqual([['character', character, ['char-tag']]]);
        expect(await listed('history-tag')).toEqual([['history', history, ['history-tag']]]);
    });

    test('a history\'s tag is taken off again', async () => {
        const history = await seedHistory();
        await assign(history, 'tag1');
        expect((await post('/api/tags/unassign', { id: history, tagId: 'tag1' })).status).toBe(200);
        expect(await tagsOf(history)).toEqual([]);
    });

    test('nothing else takes a tag', async () => {
        await user.store.lib.books.write('Lore', { name: 'Lore', entries: {} });
        const { id: book } = /** @type {{ id: bigint }} */ (await user.store.lib.books.find('Lore'));
        expect([await assign('99999', 'tag1'), await assign(String(book), 'tag1')]).toEqual([404, 404]);
    });
});

describe('invalid ids', () => {
    test.each(['/api/tags/assign', '/api/tags/unassign'])('rejects what is no id in %s', async (route) => {
        for (const id of ['', 'Alice.png', null, ['1'], { id: '1' }]) {
            expect((await post(route, { id, tagId: 'tag1' })).status).toBe(400);
        }
    });

    test('rejects what is no id in /api/tags/for', async () => {
        expect((await post('/api/tags/for', { ids: ['Alice.png'] })).status).toBe(400);
        expect((await post('/api/tags/for', { ids: [['1']] })).status).toBe(400);
    });
});

describe('/api/tags/for id limits', () => {
    const idsOf = (/** @type {number} */ length) => Array.from({ length }, (_, i) => String(1000 + i));

    test('returns a repeated id once', async () => {
        const alice = await seedCharacter('Alice.png');
        await assign(alice, 'tag1');
        const { status, body } = await post('/api/tags/for', { ids: Array(1200).fill(alice) });
        expect(status).toBe(200);
        expect(body).toEqual({ [alice]: ['tag1'] });
    });

    test('accepts 500 distinct ids', async () => {
        const { status, body } = await post('/api/tags/for', { ids: [...idsOf(500), ...idsOf(500)] });
        expect(status).toBe(200);
        expect(Object.keys(body)).toHaveLength(500);
    });

    test('returns 400 for 501 distinct ids', async () => {
        expect((await post('/api/tags/for', { ids: idsOf(501) })).status).toBe(400);
    });
});
