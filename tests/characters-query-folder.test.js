/* global BigInt */
import { describe, test, expect, beforeAll, afterAll, beforeEach, afterEach } from 'bun:test';

/** @type {Awaited<ReturnType<typeof import('./converted-user.fixture.js').emptyUser>>} */
let user;
/** @type {typeof import('./converted-user.fixture.js')} */
let fixture;
/** @type {import('express').Router} */
let router;
/** @type {import('express').Router} */
let tagsRouter;
/** @type {import('node:http').Server} */
let server;
let baseUrl;

beforeAll(async () => {
    fixture = await import('./converted-user.fixture.js');
    ({ router } = await import('../src/endpoints/characters.js'));
    ({ router: tagsRouter } = await import('../src/endpoints/tags.js'));
    const express = (await import('express')).default;
    const app = express();
    app.use(express.json());
    app.use((req, res, next) => {
        req.user = user.user;
        next();
    });
    app.use('/api/characters', router);
    app.use('/api/tags', tagsRouter);
    server = app.listen(0, '127.0.0.1');
    await new Promise(resolve => server.once('listening', resolve));
    baseUrl = `http://127.0.0.1:${server.address().port}`;
});

afterAll(() => new Promise(resolve => server.close(resolve)));

beforeEach(async () => {
    user = await fixture.emptyUser('st-query-folder-test-');
    globalThis.DATA_ROOT = user.dataRoot;
});

afterEach(() => user.close());

const post = (route, body) => fetch(`${baseUrl}${route}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

const TAGS = [
    { id: 'closedA', name: 'Closed A', folder_type: 'CLOSED' },
    { id: 'closedB', name: 'Closed B', folder_type: 'CLOSED' },
    { id: 'openC', name: 'Open C', folder_type: 'OPEN' },
    { id: 'plain', name: 'Plain' },
];
const CARRIES = {
    'c0.png': [],
    'c1.png': ['closedA'],
    'c2.png': ['closedB', 'plain'],
    'c3.png': ['closedA', 'closedB'],
    'c4.png': ['openC'],
    'c5.png': ['plain'],
    g0: ['closedA'],
    g1: [],
};

/** @type {Map<string, string>} names in `CARRIES` by id */
const NAMES = new Map();

async function seed() {
    for (const tag of TAGS) await user.store.lib.tags.create(tag);
    for (const [id, tags] of Object.entries(CARRIES)) {
        /** @type {string} */
        let made;
        if (id.endsWith('.png')) {
            const cardJson = JSON.stringify({ name: id, data: { name: id, tags: [], creator: '', character_version: '', creator_notes: '', extensions: { fav: false, world: '' } } });
            made = String((await user.store.lib.writeCard({ avatar: id }, cardJson)).id);
        } else {
            made = await fixture.writeHistory(user.store.lib, { name: id });
        }
        NAMES.set(made, id);
        for (const tagId of tags) await user.store.lib.tags.assign(BigInt(made), tagId);
    }
}

/**
 * @param {object} filter
 * @param {object} [sort]
 * @returns {Promise<string[]>} the characters and histories, sorted; folder rows left out
 */
async function listed(filter, sort = { field: 'name', order: 'asc' }) {
    const res = await post('/api/characters/query', { filter: { lists: ['characters', 'histories'], ...filter }, sort, pageSize: 100 });
    expect(res.status).toBe(200);
    const body = await res.json();
    return body.rows.filter(r => r.type !== 'folder').map(r => NAMES.get(r.item.id)).sort();
}

/** @param {any} row */
const rowKey = row => (row.type === 'folder' ? `folder:${row.item.id}` : NAMES.get(row.item.id));

/**
 * @param {object} body
 * @returns {Promise<any>}
 */
async function query(body) {
    const res = await post('/api/characters/query', { ...body, filter: { lists: ['characters', 'histories'], ...body.filter } });
    expect(res.status).toBe(200);
    return res.json();
}

/**
 * Reads the whole list `pageSize` rows at a time, following `cursor` or incrementing `page`.
 * @param {object} filter
 * @param {number} pageSize
 * @param {'cursor'|'page'} by
 */
async function everyRow(filter, pageSize, by, sort = { field: 'name', order: 'asc' }) {
    const seen = [];
    let cursor;
    for (let page = 1; page <= 50; page++) {
        const body = await query({ filter, sort, page, pageSize, ...(by === 'cursor' && cursor ? { cursor } : {}) });
        seen.push(...body.rows.map(rowKey));
        cursor = body.cursor;
        if (by === 'cursor' ? !cursor : body.rows.length < pageSize) break;
    }
    return seen;
}

describe('/query filter.folder', () => {
    test('lists unfoldered rows for "none" and tagged rows for a folder', async () => {
        await seed();
        expect(await listed({ folder: 'none' })).toEqual(['c0.png', 'c4.png', 'c5.png', 'g1']);
        expect(await listed({ folder: 'closedA' })).toEqual(['c1.png', 'c3.png', 'g0']);
        expect(await listed({ folder: 'closedB' })).toEqual(['c2.png', 'c3.png']);
    });

    test('leads "none" with the folders, open and closed, in tag order', async () => {
        await seed();
        const body = await query({ filter: { folder: 'none', folderOrder: 'alphabetical' }, sort: { field: 'name', order: 'desc' }, pageSize: 100 });
        expect(body.rows.slice(0, 3)).toEqual([
            { type: 'folder', item: expect.objectContaining({ id: 'closedA', name: 'Closed A', count: 3, countApprox: false }) },
            { type: 'folder', item: expect.objectContaining({ id: 'closedB', name: 'Closed B', count: 2, countApprox: false }) },
            { type: 'folder', item: expect.objectContaining({ id: 'openC', name: 'Open C', count: 1, countApprox: false, open: true }) },
        ]);
        expect(body.rows[0].item.open).toBeUndefined();
        expect(typeof body.rows[0].item.thing).toBe('string');
        expect(body.rows.slice(3).every(r => r.type !== 'folder')).toBe(true);
        expect(body.total).toBe(3 + 4);
    });

    test('lists an open folder\'s characters outside it too, and only them inside it', async () => {
        await seed();
        expect(await listed({ folder: 'none' })).toContain('c4.png');
        const inside = await query({ filter: { folder: 'openC' }, pageSize: 100 });
        expect(inside.rows.map(rowKey)).toEqual(['c4.png']);
        expect(inside.folder).toEqual({ id: 'openC', name: 'Open C', thing: expect.any(String) });
    });

    test('lists a closed folder\'s rows with no row before them, and names the folder in the reply', async () => {
        await seed();
        const body = await query({ filter: { folder: 'closedA' }, sort: { field: 'name', order: 'asc' }, pageSize: 100 });
        expect(body.rows.map(rowKey)).toEqual(['c1.png', 'c3.png', 'g0']);
        expect(body.total).toBe(3);
        expect(body.folder).toEqual({ id: 'closedA', name: 'Closed A', thing: expect.any(String) });
        const outside = await query({ filter: { folder: 'none' }, pageSize: 100 });
        expect(outside.folder).toBeUndefined();
    });

    test('pages a folder by its characters and histories only', async () => {
        await seed();
        for (const by of /** @type {const} */ (['cursor', 'page'])) {
            expect(await everyRow({ folder: 'closedA' }, 1, by)).toEqual(['c1.png', 'c3.png', 'g0']);
        }
        const second = await query({ filter: { folder: 'closedA' }, sort: { field: 'name', order: 'asc' }, page: 2, pageSize: 2 });
        expect(second.rows.map(rowKey)).toEqual(['g0']);
        expect(second.folder?.id).toBe('closedA');
    });

    test('combines the folder filter with tag filters', async () => {
        await seed();
        expect(await listed({ folder: 'none', tags: { include: ['plain'] } })).toEqual(['c5.png']);
        expect(await listed({ folder: 'closedB', tags: { include: ['plain'] } })).toEqual(['c2.png']);
        expect(await listed({ folder: 'closedA', tags: { include: ['plain', 'closedB'], mode: 'or' } })).toEqual(['c3.png']);
        expect(await listed({ folder: 'none', tags: { exclude: ['openC'] } })).toEqual(['c0.png', 'c5.png', 'g1']);
    });

    test('pages "none" without gaps or repeats in every sort', async () => {
        await seed();
        for (const field of ['name', 'date_added', 'chat_size', 'fav']) {
            for (const order of ['asc', 'desc']) {
                for (const by of /** @type {const} */ (['cursor', 'page'])) {
                    const rows = await everyRow({ folder: 'none', folderOrder: 'alphabetical' }, 2, by, { field, order });
                    expect({ field, order, by, folders: rows.slice(0, 3), rest: rows.slice(3).sort() })
                        .toEqual({ field, order, by, folders: ['folder:closedA', 'folder:closedB', 'folder:openC'], rest: ['c0.png', 'c4.png', 'c5.png', 'g1'] });
                }
            }
        }
    });

    test('pages many folders together with the rows after them', async () => {
        await seed();
        const many = Array.from({ length: 23 }, (_, i) => `shelf${String(i).padStart(2, '0')}`);
        for (const id of many) await user.store.lib.tags.create({ id, name: `Shelf ${id}`, folder_type: 'CLOSED' });
        const folders = ['closedA', 'closedB', 'openC', ...many].map(id => `folder:${id}`);
        for (const pageSize of [3, 5, 25, 26]) {
            for (const by of /** @type {const} */ (['cursor', 'page'])) {
                const rows = await everyRow({ folder: 'none', folderOrder: 'alphabetical' }, pageSize, by);
                expect({ pageSize, by, rows }).toEqual({ pageSize, by, rows: [...folders, 'c0.png', 'c4.png', 'c5.png', 'g1'] });
            }
        }
        const third = await query({ filter: { folder: 'none', folderOrder: 'alphabetical' }, page: 3, pageSize: 10 });
        expect(third.rows.map(rowKey)).toEqual([...folders.slice(20), 'c0.png', 'c4.png', 'c5.png', 'g1']);
        expect(third.total).toBe(26 + 4);
    });

    test('searches "none" as one flat list of every folder\'s characters and histories, with no folder rows', async () => {
        await seed();
        // "closed" matches the closed folders' tag names on their members; no folder row is a result.
        const body = await query({ filter: { folder: 'none', folderOrder: 'alphabetical', search: 'closed' }, sort: { field: 'name', order: 'asc' }, pageSize: 100 });
        expect(body.rows.map(rowKey)).toEqual(['c1.png', 'c2.png', 'c3.png', 'g0']);
        expect(body.total).toBe(4);
        const found = await query({ filter: { folder: 'none', folderOrder: 'alphabetical', search: 'png' }, sort: { field: 'name', order: 'asc' }, pageSize: 100 });
        expect(found.rows.map(rowKey)).toEqual(['c0.png', 'c1.png', 'c2.png', 'c3.png', 'c4.png', 'c5.png']);
        expect(found.total).toBe(6);
        for (const by of /** @type {const} */ (['cursor', 'page'])) {
            expect(await everyRow({ folder: 'none', search: 'png' }, 4, by)).toEqual(['c0.png', 'c1.png', 'c2.png', 'c3.png', 'c4.png', 'c5.png']);
        }
    });

    test('searches within the folder a folder case shows', async () => {
        await seed();
        expect(await listed({ folder: 'closedA', search: 'png' })).toEqual(['c1.png', 'c3.png']);
        expect(await listed({ folder: 'openC', search: 'png' })).toEqual(['c4.png']);
    });

    test('gives each folder row its first characters in the list\'s sort, in rows and hashes', async () => {
        await seed();
        const filter = { folder: 'none', folderOrder: 'alphabetical' };
        const rows = await query({ filter, sort: { field: 'name', order: 'desc' }, pageSize: 100 });
        expect(rows.rows.slice(0, 3).map(r => r.item.members.map(member => member.avatar))).toEqual([['c3.png', 'c1.png'], ['c3.png', 'c2.png'], ['c4.png']]);
        expect(rows.rows[0].item.members[0]).toHaveProperty('thumbnail');
        const res = await post('/api/characters/query', { filter: { lists: ['characters', 'histories'], ...filter }, sort: { field: 'name', order: 'asc' }, pageSize: 100, include: ['hashes'] });
        const { deserializeQueryHashesBinary } = await import('../public/scripts/query-hashes-binary.js');
        const decoded = deserializeQueryHashesBinary(await res.arrayBuffer());
        expect(decoded.leadRows.map(r => r.members.map(member => member.avatar))).toEqual([['c1.png', 'c3.png'], ['c2.png', 'c3.png'], ['c4.png']]);
        expect(decoded.folder).toBeUndefined();
        const insideRes = await post('/api/characters/query', { filter: { lists: ['characters', 'histories'], folder: 'closedA' }, sort: { field: 'name', order: 'asc' }, pageSize: 100, include: ['hashes', 'total'] });
        const inside = deserializeQueryHashesBinary(await insideRes.arrayBuffer());
        expect(inside.leadRows).toEqual([]);
        expect(inside.folder).toEqual({ id: 'closedA', name: 'Closed A', thing: expect.any(String) });
        expect(inside.hashRows.map(r => NAMES.get(r.id))).toEqual(['c1.png', 'c3.png', 'g0']);
        expect(inside.total).toBe(3);
    });

    test('puts folder rows ahead of the rows in hash responses', async () => {
        await seed();
        const res = await post('/api/characters/query', { filter: { lists: ['characters', 'histories'], folder: 'none', folderOrder: 'alphabetical' }, sort: { field: 'name', order: 'asc' }, pageSize: 4, include: ['hashes', 'total'] });
        const { deserializeQueryHashesBinary } = await import('../public/scripts/query-hashes-binary.js');
        const decoded = deserializeQueryHashesBinary(await res.arrayBuffer());
        expect(decoded.leadRows.map(r => r.id)).toEqual(['closedA', 'closedB', 'openC']);
        expect(decoded.leadRows[2].open).toBe(true);
        expect(decoded.hashRows.map(r => NAMES.get(r.id))).toEqual(['c0.png']);
        expect(decoded.total).toBe(7);

        const query = { filter: { lists: ['characters', 'histories'], folder: 'none', folderOrder: 'alphabetical' }, sort: { field: 'name', order: 'asc' } };
        const prepared = await (await post('/api/characters/bulk/prepare', { selection: { query, ranges: [[0, 4]] } })).json();
        expect(prepared.sample.map(id => NAMES.get(id))).toEqual(['c0.png', 'c4.png']);
    });

    test('changes the "none" response when a tag becomes a closed folder', async () => {
        await seed();
        const first = await (await post('/api/characters/query', { filter: { lists: ['characters', 'histories'], folder: 'none' }, pageSize: 100 })).json();
        await user.store.lib.tags.edit('plain', { folder_type: 'CLOSED' });
        const again = await (await post('/api/characters/query', { filter: { lists: ['characters', 'histories'], folder: 'none' }, pageSize: 100, ifToken: first.token })).json();
        expect(again.unchanged).not.toBe(true);
        expect(again.rows.filter(r => r.type !== 'folder').map(r => NAMES.get(r.item.id)).sort()).toEqual(['c0.png', 'c4.png', 'g1']);
        expect(again.rows.filter(r => r.type === 'folder').map(r => r.item.id).sort()).toEqual(['closedA', 'closedB', 'openC', 'plain']);
    });

    test('lists every character and history under "none" while no tag is a closed folder', async () => {
        await seed();
        for (const id of ['closedA', 'closedB']) await user.store.lib.tags.edit(id, { folder_type: 'OPEN' });
        expect(await listed({ folder: 'none' })).toEqual(Object.keys(CARRIES).sort());
        const body = await (await post('/api/characters/query', { filter: { lists: ['characters', 'histories'], folder: 'none' }, pageSize: 2 })).json();
        expect(body.total).toBe(3 + Object.keys(CARRIES).length);
    });

    test('rejects a folder cursor where the list has no folders', async () => {
        await seed();
        const body = await query({ filter: { folder: 'none' }, pageSize: 1 });
        expect(body.cursor.startsWith('f')).toBe(true);
        const rejected = await post('/api/characters/query', { filter: { lists: ['characters', 'histories'], folder: 'closedA' }, pageSize: 1, cursor: body.cursor });
        expect(rejected.status).toBe(400);
        expect((await rejected.json()).reason).toBe('invalid-cursor');
    });
});

describe('/api/tags/query filter.folderType', () => {
    test('lists only the folders of that type', async () => {
        await seed();
        const ids = async folderType => (await (await post('/api/tags/query', { filter: { folderType }, sort: { field: 'alphabetical' }, pageSize: 50 })).json()).rows.map(t => t.id).sort();
        expect(await ids('CLOSED')).toEqual(['closedA', 'closedB']);
        expect(await ids('OPEN')).toEqual(['openC']);
        expect((await post('/api/tags/query', { filter: { folderType: 'SHUT' } })).status).toBe(400);
    });
});

test('/position tells where each row of a list is, and null for one it doesn\'t have', async () => {
    await seed();
    const name = { field: 'name', order: 'asc' };
    const lists = ['characters', 'histories'];
    const position = async (/** @type {object} */ body) => (await (await post('/api/characters/position', body)).json()).position;
    for (const [filter, sort] of /** @type {[object, object][]} */ ([
        [{ folder: 'none' }, name],
        [{ folder: 'closedA' }, name],
        [{}, { field: 'name', order: 'desc' }],
        [{}, { field: 'random', seed: 7 }],
        [{ search: 'png' }, { field: 'search', order: 'asc' }],
    ])) {
        const { rows } = await query({ filter, sort, pageSize: 100 });
        const at = await Promise.all(rows.map(({ type, item }) => position({ filter: { lists, ...filter }, sort, row: { type, id: String(item.id) } })));
        expect(at).toEqual(rows.map((_, i) => i));
        expect(at.length).toBeGreaterThan(1);
    }
    const idOf = (/** @type {string} */ wanted) => [...NAMES].findLast(([, name]) => name === wanted)?.[0];
    const none = { filter: { lists, folder: 'none' }, sort: name };
    expect(await position({ ...none, row: { type: 'character', id: idOf('c1.png') } })).toBeNull();
    expect(await position({ ...none, row: { type: 'character', id: '999999' } })).toBeNull();
    expect(await position({ ...none, row: { type: 'group', id: 'an-old-key' } })).toBeNull();
    expect(await position({ ...none, row: { type: 'folder', id: 'plain' } })).toBeNull();
    expect((await post('/api/characters/position', { ...none, sort: { field: 'nonsense' }, row: { type: 'character', id: '1' } })).status).toBe(400);
});
