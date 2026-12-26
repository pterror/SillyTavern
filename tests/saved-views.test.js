import { describe, test, expect, jest, beforeAll, beforeEach, afterEach } from 'bun:test';

/** @type {typeof import('../src/saved-views.js')} */
let savedViews;
/** @type {Awaited<ReturnType<typeof import('./converted-user.fixture.js').emptyUser>>} */
let user;
/** @type {typeof import('./converted-user.fixture.js')} */
let fixture;

async function makeUser() {
    const made = await fixture.emptyUser('st-saved-views-test-');
    return made;
}

beforeAll(async () => {
    savedViews = await import('../src/saved-views.js');
    fixture = await import('./converted-user.fixture.js');
});

/** @type {Awaited<ReturnType<typeof makeUser>>[]} */
let made = [];
beforeEach(async () => {
    user = await makeUser();
    made = [user];
});

afterEach(async () => {
    for (const each of made) await each.close();
});

const list = (/** @type {object} */ o = {}) => savedViews.listSavedViews(user.directories, o);
const create = (/** @type {string} */ name, /** @type {object} */ view = {}) => savedViews.createSavedView(user.directories, { name, view });
const change = (/** @type {string} */ id, /** @type {object} */ to) => savedViews.changeSavedView(user.directories, id, to);
const remove = (/** @type {string} */ id) => savedViews.deleteSavedView(user.directories, id);
const get = async (/** @type {string} */ id) => savedViews.getSavedView(user.directories, id);
const move = (/** @type {string} */ id, /** @type {string} */ anchor, /** @type {'before' | 'after'} */ side) => savedViews.moveSavedView(user.directories, id, { anchor, side });

/** @param {object} [body] */
async function listNames(body = {}) {
    const names = [];
    let after = null;
    for (;;) {
        const { views, more, last } = await list({ ...body, after });
        names.push(...views.map(v => v.name));
        if (!more) return names;
        after = last;
    }
}

describe('saved views', () => {
    test('creates views in order and reads them back', async () => {
        const a = await create('Elves', { text: 'elf', tags: { include: [], exclude: [] } });
        await create('Favorites', { fav: true });
        expect(await listNames()).toEqual(['Elves', 'Favorites']);
        expect(await get(a.id)).toMatchObject({ name: 'Elves', view: { text: 'elf' } });
    });

    test('pages the list and matches names ignoring case and accents', async () => {
        for (let i = 0; i < 7; i++) await create(`View ${i}`);
        await create('Café crowd');
        expect(await listNames({ limit: 3 })).toEqual([...Array.from({ length: 7 }, (_, i) => `View ${i}`), 'Café crowd']);
        expect(await listNames({ contains: 'CAFE' })).toEqual(['Café crowd']);
    });

    test('change renames or replaces a view, skips the commit for no change, and knows no unknown id', async () => {
        const made = await create('A', { fav: true });
        const commit = jest.spyOn(user.store.lib.store, 'commit');
        try {
            await change(made.id, { name: 'A', view: { fav: true } });
            expect(commit).not.toHaveBeenCalled();
        } finally {
            commit.mockRestore();
        }
        expect(await change(made.id, { view: { fav: false } })).toEqual({ id: made.id, name: 'A', view: { fav: false } });
        expect(await change('nope', { name: 'x' })).toBeNull();
    });

    test('deletes a view once', async () => {
        const made = await create('Gone', {});
        await create('Kept');
        expect(await remove(made.id)).toBe(true);
        expect(await remove(made.id)).toBe(false);
        expect(await listNames()).toEqual(['Kept']);
    });

    test('moves a view before or after another', async () => {
        const ids = {};
        for (const name of ['A', 'B', 'C', 'D']) ids[name] = (await create(name)).id;
        await move(ids.D, ids.A, 'before');
        expect(await listNames()).toEqual(['D', 'A', 'B', 'C']);
        await move(ids.D, ids.B, 'after');
        expect(await listNames()).toEqual(['A', 'B', 'D', 'C']);
        expect(await move(ids.D, ids.B, 'after')).toBe('unchanged');
        for (let i = 0; i < 70; i++) {
            await move(i % 2 ? ids.C : ids.D, ids.A, 'after');
        }
        const names = await listNames();
        expect(names[0]).toBe('A');
        expect(new Set(names)).toEqual(new Set(['A', 'B', 'C', 'D']));
        expect(await move(ids.A, 'nope', 'after')).toBe('missing');
    });

    test('keeps views per user', async () => {
        await create('Mine');
        const other = await makeUser();
        made.push(other);
        const mine = user;
        user = other;
        expect(await listNames()).toEqual([]);
        await create('Theirs');
        user = mine;
        expect(await listNames()).toEqual(['Mine']);
    });

    /** @param {() => Promise<unknown>} act */
    async function commitsOf(act) {
        const commit = jest.spyOn(user.store.lib.store, 'commit');
        try {
            await act();
            return commit.mock.calls.map(([records]) => records);
        } finally {
            commit.mockRestore();
        }
    }

    const FULL = {
        text: 'elf',
        conditions: [
            { field: 'name', op: 'contains', value: 'a' },
            { field: 'tag', op: 'not_contains', value: '"b c"' },
        ],
        tags: { include: ['t1', 't2'], exclude: ['t3'], mode: 'or' },
        fav: true,
        lists: ['personas', 'histories'],
        ranges: { tokens: { min: 1, max: 5 }, chats: { max: 2 } },
        sort: { field: 'search', order: 'asc', tie: { field: 'random', order: 'desc', seed: 7 } },
        folderCase: 'none',
        extra: { deep: [1, { x: null }], also: 'kept' },
        flag: null,
    };

    test('gives a full view back as it was saved', async () => {
        const made = await create('Full', FULL);
        expect(made).toEqual({ id: made.id, name: 'Full', view: FULL });
        expect(await get(made.id)).toEqual({ id: made.id, name: 'Full', view: FULL });
        expect((await list()).views.map(v => Object.keys(v).sort())).toEqual([['id', 'name', 'view']]);
    });

    test('move respaces crowded positions and keeps the order', async () => {
        const ids = {};
        for (const name of ['A', 'B', 'C', 'D']) ids[name] = (await create(name)).id;
        /** @type {string[]} */
        let want = ['A', 'B', 'C', 'D'];
        const moveNamed = async (/** @type {string} */ id, /** @type {string} */ anchor, /** @type {'before' | 'after'} */ side) => {
            await move(ids[id], ids[anchor], side);
            want = want.filter(n => n !== id);
            want.splice(want.indexOf(anchor) + (side === 'after' ? 1 : 0), 0, id);
        };
        for (const [anchor, side] of /** @type {const} */ ([['B', 'before'], ['A', 'after']])) {
            let respaced = 0;
            for (let i = 0; i < 30; i++) {
                const commits = await commitsOf(() => moveNamed(i % 2 ? 'C' : 'D', anchor, side));
                if (commits.some(c => c.length > 1)) respaced++;
                expect(await listNames()).toEqual(want);
            }
            expect(respaced).toBeGreaterThan(0);
        }
    });

    test('delete removes the view, its conditions, ranges and entries', async () => {
        const made = await create('Full', FULL);
        const { TYPE } = await import('../src/library-codes.js');
        const lib = user.store.lib;
        const [vid] = await lib.ids(TYPE.view, [made.id]);
        const [stored] = await savedViews.storedViews(lib, [vid]);
        const parts = [...stored.conditions, ...stored.ranges.values()].map(x => x.entity.id);
        expect(parts).toHaveLength(4);
        await remove(made.id);
        expect((await lib.entities([vid, ...parts])).every(e => e === null)).toBe(true);
        const owner = await savedViews.viewOwner(lib);
        expect((await lib.store.worldQuery('entries', { book: owner, limit: 10 })).entries).toEqual([]);
    });

    test('resolves a merged tag to its target', async () => {
        const lib = user.store.lib;
        for (const id of ['old', 'new', 'other']) await lib.tags.create({ id, name: id });
        await lib.tags.delete('old', 'new');
        const made = await create('T', { tags: { include: ['old', 'new', 'other'], exclude: ['old'] }, folderCase: 'old' });
        expect((await get(made.id)).view).toEqual({ tags: { include: ['new', 'other'], exclude: ['new'] }, folderCase: 'new' });
        expect((await list()).views[0].view.tags.include).toEqual(['new', 'other']);
    });
});
