import { describe, test, expect, beforeAll, afterAll, beforeEach, afterEach } from '@jest/globals';
import { EMPTY_NAME_STYLES, storedTagDefinitions, storedTagNameStyle } from './tag-store-reads.js';

/** @type {Awaited<ReturnType<typeof import('./converted-user.fixture.js').emptyUser>>} */
let user;
/** @type {typeof import('./converted-user.fixture.js')} */
let fixture;
/** @type {import('node:http').Server} */
let server;
let baseUrl = '';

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
    user = await fixture.emptyUser('st-tags-changes-test-');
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
    let parsed = text;
    try {
        parsed = JSON.parse(text);
    } catch {
        // Not JSON: a bare status.
    }
    return { status: response.status, body: parsed };
}

/**
 * @param {string} id
 * @param {Record<string, unknown>} [fields]
 */
async function create(id, fields = {}) {
    const { status, body } = await post('/api/tags/create', { tag: { id, name: id, ...fields } });
    expect(status).toBe(200);
    expect(body.rejected).toEqual([]);
}

/** @returns {Promise<number>} */
async function cursor() {
    const { body } = await post('/api/tags/manifest');
    expect(typeof body.changesSeq).toBe('number');
    return body.changesSeq;
}

/** @param {unknown} sinceSeq */
async function changes(sinceSeq) {
    const { status, body } = await post('/api/tags/changes', { sinceSeq });
    expect(status).toBe(200);
    return body;
}

/** @param {{ tags: { id: string }[] }} page */
const ids = page => page.tags.map(tag => tag.id).sort();

describe('POST /api/tags/changes cursor', () => {
    test('reports no changes from the manifest log end', async () => {
        await create('a');
        const seq = await cursor();
        expect(await changes(seq)).toEqual({ seq, reset: false, tags: [], removed: [], hasMore: false, nameStyles: EMPTY_NAME_STYLES });
    });

    test.each([undefined, null, -1, 1.5, '3'])('resets for a sinceSeq of %p', async (sinceSeq) => {
        await create('a');
        const seq = await cursor();
        expect(await changes(sinceSeq)).toEqual({ seq, reset: true, tags: [], removed: [], hasMore: false, nameStyles: EMPTY_NAME_STYLES });
    });

    test('resets for a cursor past the log end', async () => {
        await create('a');
        const seq = await cursor();
        expect(await changes(seq + 5)).toEqual({ seq, reset: true, tags: [], removed: [], hasMore: false, nameStyles: EMPTY_NAME_STYLES });
    });
});

describe('logged writes', () => {
    test('lists a created tag with its stored definition', async () => {
        const seq = await cursor();
        await create('a', { folder_type: 'OPEN' });
        const page = await changes(seq);
        expect(page.reset).toBe(false);
        expect(page.removed).toEqual([]);
        expect(page.tags).toEqual([expect.objectContaining({ id: 'a', name: 'a', folder_type: 'OPEN' })]);
        expect(page.seq).toBe(await cursor());
    });

    test('logs nothing for a rejected create', async () => {
        await create('a');
        const seq = await cursor();
        const { body } = await post('/api/tags/create', { tag: { id: 'a', name: 'again' } });
        expect(body.rejected).toEqual([{ id: 'a', reason: 'exists' }]);
        expect(await cursor()).toBe(seq);
    });

    test('lists an edited tag as it is now', async () => {
        await create('a');
        const seq = await cursor();
        await post('/api/tags/edit', { id: 'a', patch: { name: 'renamed' } });
        const page = await changes(seq);
        expect(page.tags).toEqual([expect.objectContaining({ id: 'a', name: 'renamed' })]);

        await post('/api/tags/edit', { id: 'a', patch: { name: 'renamed' } });
        expect(await cursor()).toBe(page.seq);
    });

    test('lists a tag changed several times once', async () => {
        const seq = await cursor();
        await create('a');
        await post('/api/tags/edit', { id: 'a', patch: { name: 'one' } });
        await post('/api/tags/edit', { id: 'a', patch: { name: 'two' } });
        const page = await changes(seq);
        expect(page.tags).toEqual([expect.objectContaining({ id: 'a', name: 'two' })]);
        expect(page.seq).toBe(await cursor());
    });

    test('lists a deleted tag as removed with its merge target', async () => {
        await create('gone');
        await create('merged');
        await create('target');
        const seq = await cursor();
        await user.store.lib.tags.delete('gone');
        await user.store.lib.tags.delete('merged', 'target');
        const page = await changes(seq);
        expect(page.tags).toEqual([]);
        expect(page.removed).toEqual([{ id: 'gone', mergedInto: null }, { id: 'merged', mergedInto: 'target' }]);
    });

    test('logs nothing for a rejected delete', async () => {
        await create('a');
        const seq = await cursor();
        const { rejected } = await user.store.lib.tags.delete('a', 'nowhere');
        expect(rejected).toEqual([{ id: 'nowhere', reason: 'missing' }]);
        expect(await cursor()).toBe(seq);
    });

    test('lists a created then deleted tag as removed only', async () => {
        const seq = await cursor();
        await create('a');
        await user.store.lib.tags.delete('a');
        const page = await changes(seq);
        expect(page.tags).toEqual([]);
        expect(page.removed).toEqual([{ id: 'a', mergedInto: null }]);
    });

    test('lists pruned tags as removed', async () => {
        await create('a');
        await create('b');
        const seq = await cursor();
        const { body } = await post('/api/tags/prune', { limit: 500 });
        expect(body.deleted.sort()).toEqual(['a', 'b']);
        const page = await changes(seq);
        expect(page.removed.map(r => r.id).sort()).toEqual(['a', 'b']);
        expect(page.removed.every(r => r.mergedInto === null)).toBe(true);
    });

    test('lists every tag a move wrote with its stored sort_order', async () => {
        await create('a');
        await create('b');
        await create('c');
        const seq = await cursor();
        const { body } = await post('/api/tags/move', { id: 'c', before: 'a' });
        expect(body.rejected).toEqual([]);
        expect(body.sortOrders.length).toBeGreaterThan(0);
        const page = await changes(seq);
        expect(ids(page)).toEqual(body.sortOrders.map(w => w.id).sort());
        for (const { id, sort_order } of body.sortOrders) {
            expect(page.tags.find(tag => tag.id === id).sort_order).toBe(sort_order);
        }
    });

    test('logs nothing for a move that changes nothing', async () => {
        await create('a');
        await create('b');
        const seq = await cursor();
        const { body } = await post('/api/tags/move', { id: 'a', before: 'b' });
        expect(body.sortOrders).toEqual([]);
        expect(await cursor()).toBe(seq);
    });

    test('lists the tags a restore created or overwrote', async () => {
        await create('kept', { color: 'red' });
        const seq = await cursor();
        const { status } = await post('/api/tags/restore', {
            tags: [{ id: 'kept', name: 'kept again', color: 'blue' }, { id: 'new', name: 'new' }],
            tagMap: {},
            overwrite: true,
        });
        expect(status).toBe(200);
        const page = await changes(seq);
        expect(ids(page)).toEqual(['kept', 'new']);
        expect(page.tags.find(tag => tag.id === 'kept').name).toBe('kept again');
        expect(await storedTagNameStyle(user.store.lib, 'kept')).toEqual({ rest: [{ property: 'background-color', value: 'blue' }] });
    });

    test('logs nothing for a tag assignment', async () => {
        await create('a');
        const seq = await cursor();
        await post('/api/tags/assign', { id: 'nobody.png', tagId: 'a' });
        expect(await cursor()).toBe(seq);
    });
});

describe('reorder pass', () => {
    test('lists each written tag once in its final state', async () => {
        await create('a');
        await create('b');
        await create('c');
        const queued = await user.store.lib.tags.reorderDefinitions('c', { before: 'a' }, 'alphabetical');
        expect(queued).toEqual({ rejected: [], queued: true });
        const seq = await cursor();
        while (await user.store.lib.tags.passStep());
        const page = await changes(seq);
        expect(page.reset).toBe(false);
        const ids = page.tags.map(tag => tag.id);
        expect(new Set(ids).size).toBe(ids.length);
        expect(ids).toContain('c');
        const stored = new Map((await storedTagDefinitions(user.store.lib)).map(tag => [tag.id, tag]));
        for (const tag of page.tags) expect(tag).toEqual(stored.get(tag.id));
        expect(page.seq).toBe(await cursor());
        expect(page.seq).toBeGreaterThan(seq);
    });
});

describe('paging', () => {
    test('returns at most `limit` tags per page', async () => {
        const seq = await cursor();
        await create('a');
        await create('b');
        await create('c');
        const first = await user.store.lib.tags.changes(seq, { limit: 2 });
        expect(first).toEqual(expect.objectContaining({ reset: false, hasMore: true }));
        expect(first.seq).toBeGreaterThan(seq);
        expect(first.tags.map(tag => /** @type {any} */ (tag).id).sort()).toEqual(['a', 'b']);
        const second = await user.store.lib.tags.changes(first.seq, { limit: 2 });
        expect(second).toEqual(expect.objectContaining({ seq: await cursor(), reset: false, hasMore: false }));
        expect(second.tags.map(tag => /** @type {any} */ (tag).id)).toEqual(['c']);
    });

    test('returns no entries for a limit of 0', async () => {
        const seq = await cursor();
        await create('a');
        const page = await user.store.lib.tags.changes(seq, { limit: 0 });
        expect(page).toEqual(expect.objectContaining({ seq, reset: false, tags: [], removed: [] }));
    });
});
