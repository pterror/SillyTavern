import { describe, test, expect, beforeAll, beforeEach, afterEach } from 'bun:test';

/** @type {Awaited<ReturnType<typeof import('./converted-user.fixture.js').emptyUser>>} */
let user;
/** @type {typeof import('./converted-user.fixture.js')} */
let fixture;
/** @type {typeof import('../src/character-list.js')} */
let characterList;

beforeAll(async () => {
    fixture = await import('./converted-user.fixture.js');
    characterList = await import('../src/character-list.js');
});

beforeEach(async () => {
    user = await fixture.emptyUser('st-character-list-folders-test-');
    globalThis.DATA_ROOT = user.dataRoot;
});

afterEach(() => user.close());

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
};
const FOLDERS = ['folder:closedA', 'folder:closedB', 'folder:openC'];
const BY_NAME = /** @type {const} */ ({ field: 'name', order: 'asc' });
const NONE = { folder: 'none', folderOrder: 'alphabetical' };

/** @type {Map<string, string>} names in `CARRIES` by id */
let names = new Map();

async function seed() {
    names = new Map();
    for (const tag of TAGS) await user.store.lib.tags.create(tag);
    for (const [name, tags] of Object.entries(CARRIES)) {
        const cardJson = JSON.stringify({ name, data: { name, tags: [], creator: '', character_version: '', creator_notes: '', extensions: { fav: false, world: '' } } });
        const { id } = await user.store.lib.writeCard({ avatar: name }, cardJson);
        names.set(String(id), name);
        for (const tag of tags) await user.store.lib.tags.assign(id, tag);
    }
}

const read = (/** @type {any} */ filter, /** @type {any} */ sort = BY_NAME, { offset = 0, limit = 100 } = {}) =>
    characterList.readList(user.store.lib, { filter, sort }, { offset, limit });

const idOfRow = (/** @type {any} */ row) => String(row.id);

/** @param {Awaited<ReturnType<typeof read>>} page */
const keysOf = ({ folders, rows }) => [...folders.map(folder => `folder:${folder.id}`), ...rows.map(row => names.get(idOfRow(row)))];

const listed = async (/** @type {any} */ filter) => (await read(filter)).rows.map(row => names.get(idOfRow(row)));

/** The whole list, `limit` rows at a time. */
async function everyRow(/** @type {any} */ filter, /** @type {number} */ limit, /** @type {any} */ sort = BY_NAME) {
    const seen = [];
    for (let offset = 0; ; offset += limit) {
        const keys = keysOf(await read(filter, sort, { offset, limit }));
        seen.push(...keys);
        if (keys.length < limit) return seen;
    }
}

/** The first two rows, and everything selected: both read by the list's cursors. */
async function everyRowFollowed(/** @type {any} */ filter, /** @type {any} */ sort = BY_NAME) {
    const { folders, ids } = await characterList.firstRowsOf(user.store.lib, { filter, sort }, 2);
    const first = [...folders.map(id => `folder:${id}`), ...ids.map(id => names.get(id))];
    const everything = { all: true, selecting: true, ranges: [], excludeRanges: [], include: {}, exclude: {}, last: null };
    const selected = [];
    for await (const page of characterList.selectedIn(user.store.lib, { filter, sort }, everything)) selected.push(...page.ids.map(id => names.get(id)));
    return { first, selected };
}

describe('a list with folders', () => {
    test('leaves out what is in closed folders, and shows it in them', async () => {
        await seed();
        expect(await listed({ folder: 'none' })).toEqual(['c0.png', 'c4.png', 'c5.png']);
        expect(await listed({ folder: 'closedA' })).toEqual(['c1.png', 'c3.png']);
        expect(await listed({ folder: 'closedB' })).toEqual(['c2.png', 'c3.png']);
    });

    test('has the folders first, open and closed, in the order of the tags', async () => {
        await seed();
        const page = await read(NONE, { field: 'name', order: 'desc' });
        expect(page.folders).toEqual([
            expect.objectContaining({ id: 'closedA', name: 'Closed A', count: 2, countApprox: false, thing: expect.any(String) }),
            expect.objectContaining({ id: 'closedB', name: 'Closed B', count: 2, countApprox: false }),
            expect.objectContaining({ id: 'openC', name: 'Open C', count: 1, countApprox: false, open: true }),
        ]);
        expect(page.folders[0].open).toBeUndefined();
        expect([page.total, page.approximate, page.folder]).toEqual([3 + 3, false, null]);
    });

    test('names the folder shown, whose rows have no folders before them', async () => {
        await seed();
        const closed = await read({ folder: 'closedA' });
        expect([keysOf(closed), closed.total]).toEqual([['c1.png', 'c3.png'], 2]);
        expect(closed.folder).toEqual({ id: 'closedA', name: 'Closed A', thing: expect.any(String) });
        const open = await read({ folder: 'openC' });
        expect(keysOf(open)).toEqual(['c4.png']);
        expect(open.folder).toEqual({ id: 'openC', name: 'Open C', thing: expect.any(String) });
        expect(keysOf(await read({ folder: 'closedA' }, BY_NAME, { offset: 1, limit: 1 }))).toEqual(['c3.png']);
    });

    test('goes with tag filters', async () => {
        await seed();
        const tags = { include: [], exclude: [], mode: 'and' };
        expect(await listed({ folder: 'none', tags: { ...tags, include: ['plain'] } })).toEqual(['c5.png']);
        expect(await listed({ folder: 'closedB', tags: { ...tags, include: ['plain'] } })).toEqual(['c2.png']);
        expect(await listed({ folder: 'closedA', tags: { ...tags, include: ['plain', 'closedB'], mode: 'or' } })).toEqual(['c3.png']);
        expect(await listed({ folder: 'none', tags: { ...tags, exclude: ['openC'] } })).toEqual(['c0.png', 'c5.png']);
    });

    test('is paged without gaps or repeats in every sort', async () => {
        await seed();
        for (const field of ['name', 'date_added', 'chat_size', 'fav']) {
            for (const order of ['asc', 'desc']) {
                const rows = await everyRow(NONE, 2, { field, order });
                expect({ field, order, folders: rows.slice(0, 3), rest: rows.slice(3).sort() })
                    .toEqual({ field, order, folders: FOLDERS, rest: ['c0.png', 'c4.png', 'c5.png'] });
                const { first, selected } = await everyRowFollowed(NONE, { field, order });
                expect({ field, order, first, selected }).toEqual({ field, order, first: FOLDERS.slice(0, 2), selected: rows.slice(3) });
            }
        }
    });

    test('pages many folders together with the rows after them', async () => {
        await seed();
        const many = Array.from({ length: 23 }, (_, i) => `shelf${String(i).padStart(2, '0')}`);
        for (const id of many) await user.store.lib.tags.create({ id, name: `Shelf ${id}`, folder_type: 'CLOSED' });
        const all = [...FOLDERS, ...many.map(id => `folder:${id}`), 'c0.png', 'c4.png', 'c5.png'];
        for (const limit of [3, 5, 25, 26]) expect({ limit, rows: await everyRow(NONE, limit) }).toEqual({ limit, rows: all });
        const third = await read(NONE, BY_NAME, { offset: 20, limit: 10 });
        expect([keysOf(third), third.total]).toEqual([all.slice(20), 26 + 3]);
    });

    test('is flat while searched, whatever folder things are in', async () => {
        await seed();
        // "closed" is found in the names of the tags they have; the folders themselves aren't results.
        const byTag = await read({ ...NONE, search: 'closed' });
        expect([keysOf(byTag), byTag.total]).toEqual([['c1.png', 'c2.png', 'c3.png'], 3]);
        expect(await everyRow({ ...NONE, search: 'png' }, 4)).toEqual(Object.keys(CARRIES));
        expect((await everyRowFollowed({ ...NONE, search: 'png' })).selected).toEqual(Object.keys(CARRIES));
        expect(await listed({ folder: 'closedA', search: 'png' })).toEqual(['c1.png', 'c3.png']);
        expect(await listed({ folder: 'openC', search: 'png' })).toEqual(['c4.png']);
    });

    test('has each folder with its first characters in the order of the list', async () => {
        await seed();
        const members = (/** @type {Awaited<ReturnType<typeof read>>} */ page) => page.folders.map(folder => folder.members?.map(member => member.avatar));
        expect(members(await read(NONE))).toEqual([['c1.png', 'c3.png'], ['c2.png', 'c3.png'], ['c4.png']]);
        const down = await read(NONE, { field: 'name', order: 'desc' });
        expect(members(down)).toEqual([['c3.png', 'c1.png'], ['c3.png', 'c2.png'], ['c4.png']]);
        expect(down.folders[0].members?.[0]).toHaveProperty('thumbnail');
    });

    test('has everything while no folder is closed, and less once a tag becomes a closed one', async () => {
        await seed();
        await user.store.lib.tags.edit('plain', { folder_type: 'CLOSED' });
        expect(keysOf(await read(NONE))).toEqual([...FOLDERS, 'folder:plain', 'c0.png', 'c4.png']);
        for (const id of ['closedA', 'closedB', 'plain']) await user.store.lib.tags.edit(id, { folder_type: 'OPEN' });
        expect(await listed(NONE)).toEqual(Object.keys(CARRIES));
        expect((await read(NONE, BY_NAME, { limit: 2 })).total).toBe(4 + Object.keys(CARRIES).length);
    });

    test('tells where each of its rows is, and null for one it has not', async () => {
        await seed();
        const position = (/** @type {any} */ filter, /** @type {any} */ sort, /** @type {string} */ type, /** @type {string} */ id) =>
            characterList.positionIn(user.store.lib, { filter, sort }, { type, id });
        for (const [filter, sort] of /** @type {[any, any][]} */ ([
            [NONE, BY_NAME],
            [{ folder: 'closedA' }, BY_NAME],
            [{}, { field: 'name', order: 'desc' }],
            [{}, { field: 'random', order: 'asc', seed: 7 }],
            [{ search: 'png' }, { field: 'search', order: 'asc' }],
        ])) {
            const { folders, rows } = await read(filter, sort);
            const at = await Promise.all([
                ...folders.map(({ id }) => position(filter, sort, 'folder', id)),
                ...rows.map(row => position(filter, sort, 'character', idOfRow(row))),
            ]);
            expect(at).toEqual(at.map((_, i) => i));
            expect(at.length).toBeGreaterThan(1);
        }
        const inClosed = [...names].find(([, name]) => name === 'c1.png')?.[0] ?? '';
        for (const [type, id] of [['character', inClosed], ['character', '999999'], ['character', 'an-old-key'], ['folder', 'plain']]) {
            expect(await position(NONE, BY_NAME, type, id)).toBeNull();
        }
    });
});

test('tags are listed by the kind of folder they are', async () => {
    await seed();
    const ids = async (/** @type {string} */ folderType) => {
        const page = await user.store.lib.tags.query({ sort: 'alphabetical', folders: true, folderType, pageSize: 50, cursor: null });
        return page === 'invalid-cursor' ? page : page.rows.map(tag => tag.id);
    };
    expect(await ids('CLOSED')).toEqual(['closedA', 'closedB']);
    expect(await ids('OPEN')).toEqual(['openC']);
});
