import { describe, test, expect, beforeAll, afterAll, beforeEach, afterEach, jest } from '@jest/globals';
import { storedTagDefinitions } from './tag-store-reads.js';

/** @type {Awaited<ReturnType<typeof import('./converted-user.fixture.js').emptyUser>>} */
let user;
/** @type {typeof import('./converted-user.fixture.js')} */
let fixture;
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
    user = await fixture.emptyUser('st-tags-move-routes-test-');
    globalThis.DATA_ROOT = user.dataRoot;
});

afterEach(async () => {
    jest.restoreAllMocks();
    while (await user.store.lib.tags.passStep());
    await user.close();
});

/**
 * @param {string} route
 * @param {object} body
 */
async function post(route, body) {
    const response = await fetch(`${baseUrl}/api/tags/${route}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
    });
    return { status: response.status, body: await response.json() };
}

/** @param {string[]} ids */
async function seedOrdered(ids) {
    for (const [i, id] of ids.entries()) await user.store.lib.tags.create({ id, name: id, sort_order: i + 1 });
}

/** @param {object} [more] */
async function manual(more = {}) {
    const ids = [];
    let cursor = null;
    for (;;) {
        const { body } = await post('query', { sort: { field: 'manual' }, pageSize: 3, cursor, ...more });
        ids.push(...body.rows.map(t => t.id));
        if (body.cursor === null) return ids;
        cursor = body.cursor;
    }
}

describe('POST /api/tags/move', () => {
    test('400s without an id and exactly one of before/after', async () => {
        for (const body of [
            {}, { before: 'a' }, { id: '', before: 'a' }, { id: 5, before: 'a' },
            { id: 'x' }, { id: 'x', before: 'a', after: 'b' }, { id: 'x', before: 'a', after: null },
            { id: 'x', before: null }, { id: 'x', before: '' }, { id: 'x', after: 5 }, { id: 'x', after: ['a'] },
        ]) {
            expect({ body, status: (await post('move', body)).status }).toEqual({ body, status: 400 });
        }
    });

    test('returns ok with refused and queued false', async () => {
        await seedOrdered(['a', 'x']);
        const moved = await post('move', { id: 'x', before: 'a' });
        expect(moved.status).toBe(200);
        expect(moved.body).toMatchObject({ result: 'ok', rejected: [], queued: false });
        expect(moved.body.sortOrders.map(w => w.id)).toContain('x');
        expect(await post('move', { id: 'x', after: 'nope' })).toEqual({ status: 200, body: { result: 'ok', rejected: [{ id: 'nope', reason: 'missing' }], sortOrders: [], queued: false } });
    });

    test('places the tag before or after an anchor', async () => {
        await seedOrdered(['a', 'b', 'c', 'd']);
        const { body } = await post('move', { id: 'd', before: 'b' });
        expect(await manual()).toEqual(['a', 'd', 'b', 'c']);
        const stored = await storedTagDefinitions(user.store.lib);
        for (const { id, sort_order } of body.sortOrders) expect(stored.find(t => t.id === id).sort_order).toBe(sort_order);
        await post('move', { id: 'a', after: 'c' });
        expect(await manual()).toEqual(['d', 'b', 'c', 'a']);
        expect((await post('move', { id: 'd', before: 'b' })).body.sortOrders).toEqual([]);
    });

    test('rejects invalid anchors and missing tags without writing', async () => {
        await seedOrdered(['a', 'b']);
        await user.store.lib.tags.delete('b');
        jest.spyOn(console, 'warn').mockImplementation(() => {});
        const before = (await post('manifest', {})).body.changesSeq;
        expect((await post('move', { id: 'a', before: 'a' })).body.rejected).toEqual([{ id: 'a', reason: 'same' }]);
        expect((await post('move', { id: 'nope', after: 'a' })).body.rejected).toEqual([{ id: 'nope', reason: 'missing' }]);
        expect((await post('move', { id: 'a', after: 'b' })).body.rejected).toEqual([{ id: 'b', reason: 'deleted' }]);
        expect((await post('manifest', {})).body.changesSeq).toBe(before);
    });
});

describe('POST /api/tags/reorder', () => {
    test('400s without an id, one anchor and a valid mode', async () => {
        for (const body of [
            { before: 'a', mode: 'alphabetical' }, { id: '', before: 'a', mode: 'alphabetical' },
            { id: 'x', mode: 'alphabetical' }, { id: 'x', before: 'a', after: 'b', mode: 'alphabetical' },
            { id: 'x', before: '', mode: 'alphabetical' }, { id: 'x', after: 5, mode: 'by_entries' },
            { id: 'x', before: 'a' }, { id: 'x', before: 'a', mode: 'manual' }, { id: 'x', before: 'a', mode: 'Alphabetical' },
            { id: 'x', before: 'a', mode: null }, { id: 'x', before: 'a', mode: ['alphabetical'] },
        ]) {
            expect({ body, status: (await post('reorder', body)).status }).toEqual({ body, status: 400 });
        }
    });

    test('queues the reorder for a later pass', async () => {
        await seedOrdered(['c', 'a', 'b']);
        // The pass otherwise starts on the reorder and may write before the next request.
        await user.store.lib.tags.stopPass();
        const before = (await post('manifest', {})).body.changesSeq;
        expect(await post('reorder', { id: 'c', before: 'a', mode: 'alphabetical' })).toEqual({ status: 200, body: { result: 'ok', rejected: [], queued: true } });
        expect((await post('manifest', {})).body.changesSeq).toBe(before);
        while (await user.store.lib.tags.passStep());
        expect(await manual()).toEqual(['c', 'a', 'b']);
    });

    test('queues nothing for a rejected reorder', async () => {
        await seedOrdered(['a']);
        await user.store.lib.tags.create({ id: 'd', name: 'd', sort_order: 2 });
        await user.store.lib.tags.delete('d');
        jest.spyOn(console, 'warn').mockImplementation(() => {});
        const rejections = [
            [{ id: 'a', before: 'a' }, [{ id: 'a', reason: 'same' }]],
            [{ id: 'd', before: 'a' }, [{ id: 'd', reason: 'deleted' }]],
            [{ id: 'a', after: 'd' }, [{ id: 'd', reason: 'deleted' }]],
            [{ id: 'nope', after: 'a' }, [{ id: 'nope', reason: 'missing' }]],
            [{ id: 'a', after: 'nope' }, [{ id: 'nope', reason: 'missing' }]],
        ];
        for (const [body, rejected] of rejections) {
            expect(await post('reorder', { ...body, mode: 'alphabetical' })).toEqual({ status: 200, body: { result: 'ok', rejected, queued: false } });
        }
    });
});
