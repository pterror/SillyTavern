/* global BigInt */
import { describe, test, expect, beforeAll, afterAll, beforeEach, afterEach } from 'bun:test';

import { deleteCharacters } from '../src/bin.js';

/** @type {Awaited<ReturnType<typeof import('./converted-user.fixture.js').emptyUser>>} */
let user;

/** @type {import('node:http').Server} */
let server;
let baseUrl;

beforeAll(async () => {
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
    user = await (await import('./converted-user.fixture.js')).emptyUser('st-characters-bulk-test-');
    globalThis.DATA_ROOT = user.dataRoot;
});

afterEach(() => user.close());

/** @returns {Promise<{ status: number, body: any, text: string }>} */
async function post(route, body) {
    const response = await fetch(`${baseUrl}/api/characters${route}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
    });
    const text = await response.text();
    let parsed = null;
    try { parsed = JSON.parse(text); } catch { /* not JSON */ }
    return { status: response.status, body: parsed, text };
}

/**
 * @param {string} route
 * @param {object} body
 * @returns {Promise<any[]>}
 */
async function postLines(route, body) {
    const { status, text } = await post(route, body);
    expect(status).toBe(200);
    return text.split('\n').filter(Boolean).map(line => JSON.parse(line));
}

/**
 * @param {string} avatar
 * @param {boolean} isFav
 */
async function seedCharacter(avatar, isFav = false) {
    const name = avatar.replace(/\.png$/, '');
    const cardJson = JSON.stringify({
        name,
        fav: isFav,
        data: { name, tags: [], creator: '', character_version: '', creator_notes: '', extensions: { fav: isFav, world: '' } },
    });
    return String((await user.store.lib.writeCard({ avatar }, cardJson)).id);
}

async function seedMany(n) {
    /** @type {string[]} */
    const avatars = [];
    /** @type {string[]} */
    const ids = [];
    for (let i = 0; i < n; i++) avatars.push(`C${String(i).padStart(4, '0')}.png`);
    user.store.lib.beginBatch();
    try {
        for (let i = 0; i < n; i += 100) {
            ids.push(...await Promise.all(avatars.slice(i, i + 100).map((avatar, j) => seedCharacter(avatar, (i + j) % 3 === 0))));
        }
    } finally {
        user.store.lib.endBatch();
    }
    return ids;
}

const LIST = { filter: {}, sort: { field: 'name', order: 'asc' } };

/**
 * @param {object} selection
 * @returns {Promise<string[]>}
 */
async function selectedIds(selection) {
    const ids = [];
    let after;
    for (;;) {
        const { body } = await post('/bulk/ids', { selection, after });
        ids.push(...body.ids);
        if (!body.more) return ids;
        after = body.after;
    }
}

describe('POST /api/characters/bulk/prepare', () => {
    test('selects all filter matches minus exclusions plus picks', async () => {
        const ids = await seedMany(30);
        const favs = ids.filter((_, i) => i % 3 === 0);

        const selection = { query: { filter: { fav: true }, sort: LIST.sort }, all: true, exclude: [favs[0]], include: [ids[1]] };
        const { status, body } = await post('/bulk/prepare', { selection, current: favs[1] });

        expect(status).toBe(200);
        expect(body.count).toBe(favs.length);
        expect(body.containsCurrent).toBe(true);
        expect(body.missing).toEqual([]);
        expect((await selectedIds(selection)).sort()).toEqual([...favs.slice(1), ids[1]].sort());
    });

    test('resolves ranges as list positions across pages', async () => {
        const ids = await seedMany(1030);

        const selection = { query: LIST, ranges: [[5, 9], [995, 1004]] };
        const { body } = await post('/bulk/prepare', { selection });

        expect(body.count).toBe(15);
        expect((await selectedIds(selection)).sort()).toEqual([...ids.slice(5, 10), ...ids.slice(995, 1005)].sort());
    }, 60000);

    test('excludes excludeRanges positions from all', async () => {
        const ids = await seedMany(20);

        const selection = { query: LIST, all: true, excludeRanges: [[0, 4]], include: [ids[2]] };
        await post('/bulk/prepare', { selection });

        expect((await selectedIds(selection)).sort()).toEqual([...ids.slice(5), ids[2]].sort());
    });

    test('reports picked ids without a character as missing', async () => {
        const [first] = await seedMany(3);

        const { body } = await post('/bulk/prepare', { selection: { include: [first, '99999'] } });

        expect(body.count).toBe(1);
        expect(body.missing).toEqual(['99999']);
    });

    test('rejects malformed selections and rules without a list', async () => {
        expect((await post('/bulk/prepare', { selection: { all: true } })).status).toBe(400);
        expect((await post('/bulk/prepare', { selection: { query: LIST, ranges: [[1]] } })).status).toBe(400);
        expect((await post('/bulk/prepare', { selection: { include: ['x.png'] } })).status).toBe(400);
        expect((await post('/bulk/prepare', {})).status).toBe(400);
    });

    test('samples at most the first 30 characters', async () => {
        await seedMany(40);
        const { body } = await post('/bulk/prepare', { selection: { query: LIST, all: true } });
        expect(body.count).toBe(40);
        expect(body.sample).toHaveLength(30);
    });
});

describe('POST /api/characters/bulk/run', () => {
    test('toggles fav per character in batches', async () => {
        const ids = await seedMany(1200);
        const selection = { query: LIST, all: true };

        const lines = await postLines('/bulk/run', { selection, action: 'fav', watch: ids.slice(0, 2) });

        expect(lines.filter(line => line.type === 'item')).toEqual([
            { type: 'item', id: ids[0], fav: false },
            { type: 'item', id: ids[1], fav: true },
        ]);
        expect(lines.filter(line => line.type === 'progress')).toEqual([
            { type: 'progress', done: 1000, failed: 0 },
            { type: 'progress', done: 1200, failed: 0 },
        ]);
        expect(lines[lines.length - 1]).toEqual({ type: 'done', done: 1200, failed: 0 });
        const stored = await user.store.lib.entities(ids.map(BigInt), { fields: [], lists: [] });
        expect(stored.filter(e => e.fav).length).toBe(1200 - Math.ceil(1200 / 3));
    }, 60000);

    test('puts exactly the selected characters in the bin', async () => {
        const ids = await seedMany(12);
        const selection = { query: LIST, ranges: [[2, 6]] };

        const lines = await postLines('/bulk/run', { selection, action: 'delete' });

        expect(lines[lines.length - 1]).toEqual({ type: 'done', done: 5, failed: 0 });
        const { body: exists } = await post('/exists', { ids });
        expect(ids.filter(id => exists[id])).toEqual([...ids.slice(0, 2), ...ids.slice(7)]);
    });

    test('reports failed characters and continues with the rest', async () => {
        const [stays, goes] = await seedMany(3);
        const selection = { include: [stays, goes] };
        await deleteCharacters(user.store, user.directories, [BigInt(goes)], { actor: { user: 'u', session: null } });

        const lines = await postLines('/bulk/run', { selection, action: 'fav' });

        expect(lines.filter(line => line.type === 'failed').map(line => line.id)).toEqual([goes]);
        expect(lines[lines.length - 1]).toEqual({ type: 'done', done: 1, failed: 1 });
    });

    test('adds, lists shared, removes and resets tags', async () => {
        const ids = await seedMany(4);
        const { tags } = user.store.lib;
        const tagsOf = async i => (await tags.tagIdsFor([BigInt(ids[i])]))[ids[i]] ?? [];
        for (const id of ['own', 'shared', 'other']) await tags.create({ id, name: id });
        await tags.assign(BigInt(ids[0]), 'own');
        const selection = { include: ids.slice(0, 3) };

        await postLines('/bulk/run', { selection, action: 'tag-add', options: { tagIds: ['shared', 'other'] } });
        expect((await post('/bulk/mutual-tags', { selection })).body.tagIds.sort()).toEqual(['other', 'shared']);

        await postLines('/bulk/run', { selection, action: 'tag-remove', options: { tagIds: ['other'] } });
        expect((await post('/bulk/mutual-tags', { selection })).body.tagIds).toEqual(['shared']);
        expect((await tagsOf(0)).sort()).toEqual(['own', 'shared']);
        expect(await tagsOf(3)).toEqual([]);

        await postLines('/bulk/run', { selection, action: 'tag-reset' });
        expect(await tagsOf(0)).toEqual([]);
        expect(await tagsOf(1)).toEqual([]);
    });

    test('returns 400 without a selection or for an unknown action', async () => {
        const selection = { include: await seedMany(1) };
        const noSelection = await post('/bulk/run', { job: 'nope', action: 'fav' });
        expect(noSelection.status).toBe(400);
        expect(noSelection.body.reason).toBe('selection-required');
        expect((await post('/bulk/run', { selection, action: 'explode' })).status).toBe(400);
    });
});
