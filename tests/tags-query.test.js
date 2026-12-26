import { describe, test, expect, beforeAll, beforeEach, afterEach, jest } from 'bun:test';
import { NamedThings } from './tag-store-reads.js';

jest.setTimeout(60000);

/** @type {Awaited<ReturnType<typeof import('./converted-user.fixture.js').emptyUser>>} */
let user;
/** @type {typeof import('./converted-user.fixture.js')} */
let fixture;
/** @type {NamedThings} */
let things;
/** @type {(name: string) => string} */
let tagNameKey;
/** @type {typeof import('../src/tag-order.js').tagDerivedColumns} */
let tagDerivedColumns;
beforeAll(async () => {
    fixture = await import('./converted-user.fixture.js');
    ({ tagNameKey } = await import('../public/scripts/hash-utils.js'));
    ({ tagDerivedColumns } = await import('../src/tag-order.js'));
});

beforeEach(async () => {
    things = new NamedThings();
    user = await fixture.emptyUser('st-tags-query-test-');
    globalThis.DATA_ROOT = user.dataRoot;
    model = [];
});

afterEach(async () => {
    jest.restoreAllMocks();
    await user.close();
});

/** @type {{ tag: any, count: number }[]} */
let model = [];

/**
 * @param {Partial<Parameters<import('../src/library-engine-tags.js').LibraryTags['query']>[0]>} params
 * @returns {Promise<any>}
 */
const query = params => user.store.lib.tags.query({ sort: 'manual', pageSize: 50, cursor: null, ...params });

/**
 * @param {object} body
 * @returns {Promise<{ ids: string[], requests: number, capped: number }>}
 */
async function queryAll(body) {
    const ids = [];
    let cursor = null;
    let requests = 0;
    let capped = 0;
    for (;;) {
        const page = await query({ ...body, cursor });
        requests++;
        if (page.more) capped++;
        ids.push(...page.rows.map(t => t.id));
        if (page.cursor === null) {
            expect(page.more).toBe(false);
            return { ids, requests, capped };
        }
        cursor = page.cursor;
        if (requests > 10000) throw new Error('cursor does not advance');
    }
}

function mixedTags() {
    const orders = [undefined, 3, 3, null, '7', 'abc', { at: 1 }, 1.5, 'Infinity', '-Infinity', 0, -2, true, 3];
    const folders = [undefined, 'NONE', 'OPEN', 'CLOSED', null];
    const names = ['Alpha', 'alpha', 'Álpha', 'Beta', 'beta two', 'Gamma', 'Zed', 'zeta', 'ćwierć', '😀 smile', 'b', 'ab', 'Abc'];
    const tags = [];
    for (let i = 0; i < 70; i++) {
        const tag = { id: `t${String(i).padStart(3, '0')}`, name: names[i % names.length] + (i % 4 === 0 ? '' : ` ${i % 5}`) };
        const order = orders[i % orders.length];
        if (order !== undefined) tag.sort_order = order;
        const folder = folders[i % folders.length];
        if (folder !== undefined) tag.folder_type = folder;
        tags.push(tag);
    }
    tags.push({ id: 'nameless', sort_order: 3 });
    return tags;
}

/** @param {string} name */
async function seedCharacter(name) {
    things.set(name, (await user.store.lib.writeCard({ avatar: `${name}.png` }, JSON.stringify({ name, data: { name, tags: [], extensions: {} } }))).id);
}

/**
 * @param {string} name
 * @param {string} tagId
 */
async function assign(name, tagId) {
    expect((await user.store.lib.tags.assign(things.id(name), tagId)).result).toBe('ok');
}

/**
 * @param {object[]} tags
 */
async function seed(tags) {
    for (let i = 0; i < tags.length; i += 200) {
        await Promise.all(tags.slice(i, i + 200).map(tag => user.store.lib.writeTag(/** @type {any} */ (tag))));
    }
    for (const name of ['c0', 'c1', 'c2', 'gone']) await seedCharacter(name);
    for (const [i, tag] of tags.entries()) {
        for (let n = 0; n < i % 4; n++) await assign(`c${n}`, /** @type {any} */ (tag).id);
        if (i % 9 === 0) {
            await assign('gone', /** @type {any} */ (tag).id);
            await user.store.lib.tags.unassign(things.id('gone'), /** @type {any} */ (tag).id);
        }
    }
    model = tags.map((tag, i) => ({ tag, count: i % 4 }));
}

/**
 * @param {string} a
 * @param {string} b
 */
const bytes = (a, b) => Buffer.compare(Buffer.from(a, 'utf8'), Buffer.from(b, 'utf8'));

/**
 * @param {string} sort
 * @param {{ used?: boolean, folders?: boolean, search?: string, name?: string, contains?: string, ids?: string[] }} filter
 */
function expected(sort, filter) {
    const items = model.map(({ tag, count }, r) => {
        const { sortOrder, isFolder } = tagDerivedColumns(tag);
        return { id: tag.id, r, s: sortOrder, k: typeof tag.name === 'string' ? tagNameKey(tag.name) : '', c: count, folder: isFolder === 1 };
    }).filter(t => (!filter.used || t.c > 0)
        && (!filter.folders || t.folder)
        && (!filter.search || Buffer.from(t.k).subarray(0, Buffer.byteLength(tagNameKey(filter.search.trim()))).equals(Buffer.from(tagNameKey(filter.search.trim()))))
        && (filter.name === undefined || t.k === tagNameKey(filter.name))
        && (!filter.contains?.trim() || Buffer.from(t.k).includes(Buffer.from(tagNameKey(filter.contains.trim()))))
        && (!filter.ids || filter.ids.includes(t.id)));
    items.sort((a, b) => {
        let d = 0;
        if (sort === 'by_entries') d = (b.c - a.c) || bytes(a.k, b.k);
        else if (sort === 'alphabetical') d = bytes(a.k, b.k);
        else if (a.s !== null && b.s !== null) d = a.s < b.s ? -1 : a.s > b.s ? 1 : 0;
        else if (a.s !== null) d = -1;
        else if (b.s !== null) d = 1;
        else d = bytes(a.k, b.k);
        // Ties fall to entity id, which `writeTag` takes in call order even though `seed` writes concurrently.
        return d || a.r - b.r;
    });
    return items.map(t => t.id);
}

const SORTS = ['manual', 'alphabetical', 'by_entries'];
const FILTERS = [
    {},
    { used: true },
    { folders: true },
    { used: true, folders: true },
    { search: 'al' },
    { search: ' AL ' },
    { search: 'alpha', folders: true },
    { search: 'b', used: true },
    { search: 'zzz' },
    { name: 'ALPHA' },
    { name: 'Alpha', used: true, folders: true },
    { name: 'nope' },
    { ids: ['t005', 't001', 't040', 'missing', 't033', 'nameless'] },
    { ids: ['t005', 't001', 't040', 't033'], search: 'a', folders: true },
    { contains: 'lph' },
    { contains: ' ETA ' },
    { contains: 'ÁLP', used: true },
    { contains: 'a', folders: true },
    { contains: 'a 1', search: 'al' },
    { contains: '   ' },
    { contains: 'zzz' },
    { ids: ['t005', 't001', 't040', 't033', 't013'], contains: 'a' },
];

describe('tags.query', () => {
    describe('indexed path', () => {
        test('pages every sort and filter in the expected order', async () => {
            await seed(mixedTags());
            for (const sort of SORTS) {
                for (const filter of FILTERS) {
                    const want = expected(sort, filter);
                    const got = await queryAll({ sort, ...filter, search: filter.search?.trim(), contains: filter.contains?.trim() || undefined, pageSize: 4 });
                    expect({ sort, filter, ids: got.ids }).toEqual({ sort, filter, ids: want });
                    expect(got.capped).toBe(0);
                }
            }
        });

        test('omits deleted tags', async () => {
            await seed(mixedTags());
            await user.store.lib.tags.delete('t002', null);
            await user.store.lib.tags.delete('t014', null);
            model = model.filter(({ tag }) => tag.id !== 't002' && tag.id !== 't014');
            for (const sort of SORTS) {
                const got = await queryAll({ sort, pageSize: 9 });
                expect(got.ids).not.toContain('t002');
                expect(got.ids).not.toContain('t014');
                expect(got.ids).toEqual(expected(sort, {}));
            }
        });
    });

    describe('counts, indexed path', () => {
        test('counts page rows from tag_usage only when asked', async () => {
            await seed(mixedTags());
            const usage = new Map(model.map(({ tag, count }) => [tag.id, count]));
            for (const sort of SORTS) {
                const plain = await query({ sort, pageSize: 7 });
                expect(plain).not.toHaveProperty('counts');
                expect(plain).not.toHaveProperty('approximate');

                let cursor = null;
                do {
                    const body = await query({ sort, pageSize: 7, counts: true, cursor });
                    const ids = body.rows.map(t => t.id);
                    expect(body.counts).toEqual(Object.fromEntries(ids.map(id => [id, usage.get(id) ?? 0])));
                    expect(body.approximate).toEqual([]);
                    cursor = body.cursor;
                } while (cursor !== null);
            }
        });

        test('counts merged carriers toward the target as approximate', async () => {
            for (const tag of [{ id: 'source', name: 'Source' }, { id: 'target', name: 'Target' }, { id: 'other', name: 'Other' }]) await user.store.lib.writeTag(tag);
            for (const name of ['a', 'b']) await seedCharacter(name);
            for (const [name, tag] of [['a', 'source'], ['b', 'source'], ['a', 'target'], ['a', 'other']]) await assign(name, tag);
            await user.store.lib.tags.delete('source', 'target');

            let body;
            const deadline = Date.now() + 10_000;
            do {
                body = await query({ sort: 'alphabetical', counts: true });
                expect(body.approximate.filter(id => id !== 'target')).toEqual([]);
            } while (body.approximate.length > 0 && Date.now() < deadline && await new Promise(resolve => setTimeout(resolve, 20, true)));
            expect(body.rows.map(t => t.id)).toEqual(['other', 'target']);
            expect(body.counts).toEqual({ other: 1, target: 2 });
            expect(body.approximate).toEqual([]);
        });

        test('counts a batch-imported character once', async () => {
            for (const tag of [{ id: 'buffered', name: 'Buffered' }, { id: 'both', name: 'Both' }, { id: 'unused', name: 'Unused' }]) await user.store.lib.writeTag(tag);
            const { lib } = user.store;
            await seedCharacter('Stored');
            await assign('Stored', 'both');

            lib.beginBatch();
            try {
                await seedCharacter('Bob');
                await assign('Bob', 'buffered');
                await assign('Bob', 'both');
                await assign('Stored', 'both');

                const body = await query({ sort: 'alphabetical', counts: true });
                expect(body.counts).toEqual({ both: 2, buffered: 1, unused: 0 });
                expect(body.approximate).toEqual([]);
                expect(await user.store.lib.tags.countUnused()).toBe(1);
            } finally {
                lib.endBatch();
            }
            const after = await query({ sort: 'alphabetical', counts: true });
            expect(after.counts).toEqual({ both: 2, buffered: 1, unused: 0 });
        });
    });

});
