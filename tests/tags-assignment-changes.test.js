import { describe, test, expect, beforeAll, afterAll, beforeEach, afterEach, jest } from 'bun:test';

import { NamedThings } from './tag-store-reads.js';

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
    const { router: tagsRouter } = await import('../src/endpoints/tags.js');

    const express = (await import('express')).default;
    const app = express();
    app.use(express.json());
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
    things = new NamedThings();
    user = await fixture.emptyUser('st-tags-assignment-changes-test-');
    globalThis.DATA_ROOT = user.dataRoot;
});

afterEach(() => user.close());

/** @returns {Promise<{ status: number, body: any }>} */
async function post(urlPath, body = {}) {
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

/** @param {string} name */
async function seedCharacter(name) {
    const cardJson = JSON.stringify({
        name,
        data: { name, tags: [], creator: '', character_version: '', creator_notes: '', extensions: { fav: false, world: '' } },
    });
    things.set(name, (await user.store.lib.writeCard({ avatar: `${name}.png` }, cardJson)).id);
}

/** @param {string} name */
async function seedHistory(name) {
    things.set(name, await fixture.writeHistory(user.store.lib, { name }));
}

/** @param {string[]} ids */
async function createTags(ids) {
    for (const id of ids) {
        expect((await user.store.lib.tags.create({ id, name: id })).rejected).toEqual([]);
    }
}

const idOf = (/** @type {string} */ name) => String(things.id(name));
const assign = (/** @type {string} */ name, /** @type {string} */ tagId) => post('/api/tags/assign', { id: idOf(name), tagId });

/** @returns {Promise<number>} */
async function currentSeq() {
    const { status, body } = await post('/api/tags/manifest');
    expect(status).toBe(200);
    expect(typeof body.assignmentChangesSeq).toBe('number');
    return body.assignmentChangesSeq;
}

/** @param {unknown} sinceSeq */
async function changes(sinceSeq) {
    const { status, body } = await post('/api/tags/assignment-changes', { sinceSeq });
    expect(status).toBe(200);
    return body;
}

describe('POST /api/tags/assignment-changes', () => {
    test('lists characters and histories with later tag changes once', async () => {
        for (const name of ['Alice', 'Bob']) await seedCharacter(name);
        for (const name of ['Trio', 'Duo']) await seedHistory(name);
        const since = await currentSeq();

        expect((await assign('Alice', 'a')).status).toBe(200);
        expect((await assign('Alice', 'b')).status).toBe(200);
        expect((await assign('Trio', 'a')).status).toBe(200);
        expect((await post('/api/tags/unassign', { id: idOf('Alice'), tagId: 'b' })).status).toBe(200);

        const page = await changes(since);
        expect(page.reset).toBe(false);
        expect(page.hasMore).toBe(false);
        expect(page.ids.sort()).toEqual([idOf('Alice'), idOf('Trio')].sort());
        expect(page.seq).toBe(page.endSeq);

        expect(await changes(page.seq)).toMatchObject({ reset: false, ids: [], hasMore: false, seq: page.seq });
    });

    test('omits characters without tag writes and those deleted for good', async () => {
        const { deleteCharacters, emptyBin } = await import('../src/bin.js');
        await seedCharacter('Alice');
        await seedCharacter('Bob');
        const since = await currentSeq();

        await user.store.lib.setFav(things.id('Alice'), true);
        expect((await assign('Bob', 'a')).status).toBe(200);
        await deleteCharacters(user.store, user.directories, [things.id('Bob')], { actor: { user: 'u', session: null } });
        await emptyBin(user.store, user.directories);

        const page = await changes(since);
        expect(page.reset).toBe(false);
        expect(page.ids).toEqual([]);
        expect(page.seq).toBe(page.endSeq);
    });

    test('lists what a restore wrote', async () => {
        await createTags(['a', 'b']);
        await seedCharacter('Alice');
        await seedHistory('Trio');

        const since = await currentSeq();
        const restore = await post('/api/tags/restore', { tags: [], tagMap: { 'Alice.png': ['a'], [`history-${idOf('Trio')}`]: ['b'] }, overwrite: false });
        expect(restore.status).toBe(200);
        expect((await changes(since)).ids.sort()).toEqual([idOf('Alice'), idOf('Trio')].sort());
    });

    test('pages at 500 until the end is reached', async () => {
        const { tags } = user.store.lib;
        const characters = Array.from({ length: 550 }, (_, i) => `C${String(i).padStart(3, '0')}`);
        for (const name of characters) await seedCharacter(name);
        await seedHistory('Trio');
        const since = await currentSeq();

        for (const name of characters) expect((await tags.assign(things.id(name), 't')).result).toBe('ok');
        for (let i = 0; i < 150; i++) {
            expect((await tags.assign(things.id('Trio'), 't')).result).toBe('ok');
            expect(await tags.unassign(things.id('Trio'), 't')).toBe('ok');
        }

        const first = await changes(since);
        expect(first.reset).toBe(false);
        expect(first.hasMore).toBe(true);
        expect(first.ids).toEqual(characters.slice(0, 500).map(idOf));

        const second = await changes(first.seq);
        expect(second.hasMore).toBe(false);
        expect(second.ids).toEqual([...characters.slice(500), 'Trio'].map(idOf));
        expect(second.seq).toBe(second.endSeq);
    }, 60000);

    test.each([undefined, null, -1, 1.5, '3', 999999])('resets for %j, which is no place in the feed', async (since) => {
        await seedCharacter('Alice');
        expect((await assign('Alice', 'a')).status).toBe(200);
        const end = await currentSeq();
        expect(await changes(since)).toEqual({ seq: end, endSeq: end, reset: true, ids: [], hasMore: false });
    });
});

describe('POST /api/tags/assign', () => {
    const tagsFor = async (/** @type {string[]} */ ...names) => things.named((await post('/api/tags/for', { ids: names.map(idOf) })).body);

    test('returns the requested tag and whether it is stored', async () => {
        await createTags(['a']);
        await seedCharacter('Alice');
        await seedHistory('Trio');
        for (const name of ['Alice', 'Trio', 'Alice']) {
            expect((await assign(name, 'a')).body).toEqual({ result: 'ok', assigned: 'a', reason: null, defined: true });
        }

        expect((await assign('Alice', 'nobody')).body).toEqual({ result: 'ok', assigned: 'nobody', reason: null, defined: false });
        expect(await tagsFor('Alice')).toEqual({ Alice: ['a', 'nobody'] });
    });

    test('returns the merge target of a deleted tag, or null', async () => {
        jest.spyOn(console, 'warn').mockImplementation(() => {});
        await createTags(['x', 'y', 'd']);
        await seedCharacter('Alice');
        await seedHistory('Trio');
        expect((await user.store.lib.tags.delete('x', 'y')).rejected).toEqual([]);
        expect((await user.store.lib.tags.delete('d')).rejected).toEqual([]);

        for (const name of ['Alice', 'Trio']) {
            expect((await assign(name, 'x')).body).toEqual({ result: 'ok', assigned: 'y', reason: 'merged', defined: true });
            expect((await assign(name, 'd')).body).toEqual({ result: 'ok', assigned: null, reason: 'deleted', defined: false });
        }
        expect(await tagsFor('Alice', 'Trio')).toEqual({ Alice: ['y'], Trio: ['y'] });
    });

    test('returns 404 for an unknown character or history', async () => {
        expect((await post('/api/tags/assign', { id: '4242', tagId: 'a' })).status).toBe(404);
    });
});
