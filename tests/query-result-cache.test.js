import { describe, test, expect, jest, beforeEach } from '@jest/globals';

const instances = new Map();
jest.unstable_mockModule('../public/lib.js', () => ({
    localforage: {
        createInstance: ({ name }) => {
            if (!instances.has(name)) {
                const data = new Map();
                instances.set(name, {
                    data,
                    getItem: async key => (data.has(key) ? structuredClone(data.get(key)) : null),
                    setItem: async (key, value) => { data.set(key, structuredClone(value)); return value; },
                    removeItem: async key => { data.delete(key); },
                });
            }
            return instances.get(name);
        },
    },
}));
const cache = await import('../public/scripts/query-result-cache.js');
cache.setQueryCacheUser('tester');

const entryOf = (kb, token = 't') => ({ hashRows: [{ id: 'x'.repeat(kb * 1024) }], token, seq: 1 });
const keys = () => [...(instances.get('SillyTavern_QueryCache_tester')?.data.keys() ?? [])].filter(key => key !== '__index__').sort();

describe('query result cache', () => {
    beforeEach(() => instances.get('SillyTavern_QueryCache_tester')?.data.clear());

    test('reads back a cached page and null for a missing one', async () => {
        await cache.writeQueryCache('a', entryOf(1, 'tok-a'));
        expect((await cache.readQueryCache('a'))?.token).toBe('tok-a');
        expect(await cache.readQueryCache('missing')).toBeNull();
    });

    test('evicts least recently used entries past the size budget', async () => {
        for (const key of ['a', 'b', 'c']) {
            await cache.writeQueryCache(key, entryOf(1200));
            await new Promise(resolve => setTimeout(resolve, 5));
        }
        await cache.readQueryCache('a');
        await new Promise(resolve => setTimeout(resolve, 5));
        await cache.writeQueryCache('d', entryOf(1200));
        expect(keys()).toEqual(['a', 'c', 'd']);
    });

    test('never evicts a pinned entry until it is released', async () => {
        await cache.writeQueryCache('pinned', entryOf(1200));
        await cache.pinQueryCache('view-1', ['pinned']);
        expect(await cache.pinnedQueryCacheKeys('view-1')).toEqual(['pinned']);
        for (const key of ['b', 'c', 'd', 'e']) {
            await new Promise(resolve => setTimeout(resolve, 5));
            await cache.writeQueryCache(key, entryOf(1200));
        }
        expect(keys()).toContain('pinned');

        await cache.pinQueryCache('view-1', []);
        await new Promise(resolve => setTimeout(resolve, 5));
        await cache.writeQueryCache('f', entryOf(1200));
        expect(keys()).not.toContain('pinned');
    });

    test('keeps a page pinned before it is cached', async () => {
        await cache.pinQueryCache('view-2', ['later']);
        await cache.writeQueryCache('later', entryOf(1200));
        for (const key of ['b', 'c', 'd', 'e']) {
            await new Promise(resolve => setTimeout(resolve, 5));
            await cache.writeQueryCache(key, entryOf(1200));
        }
        expect(keys()).toContain('later');
        expect(await cache.pinnedQueryCacheKeys('view-2')).toEqual(['later']);
        await cache.pinQueryCache('view-2', []);
        expect(await cache.pinnedQueryCacheKeys('view-2')).toEqual([]);
    });

    test('skips an entry larger than the budget', async () => {
        await cache.writeQueryCache('huge', entryOf(5 * 1024));
        expect(keys()).toEqual([]);
    });

    test('stores a cursor with its page or alone for a response without rows', async () => {
        void cache.writeQueryCache('page', { ...entryOf(1), cursor: 'p1' });
        expect(await cache.readQueryCursor('page')).toBe('p1');
        await cache.writeQueryCursor('total-only', 'j1');
        expect(await cache.readQueryCursor('total-only')).toBe('j1');
        expect(await cache.readQueryCache('total-only')).toBeNull();
        expect(await cache.readQueryCursor('missing')).toBeNull();
    });

    test('updates a cached cursor without rewriting its rows', async () => {
        await cache.writeQueryCache('page', { ...entryOf(1, 'tok'), cursor: 'p1' });
        await cache.writeQueryCursor('page', undefined);
        expect(await cache.readQueryCursor('page')).toBeNull();
        expect((await cache.readQueryCache('page'))?.token).toBe('tok');
        await cache.writeQueryCursor('alone', 'j1');
        await cache.writeQueryCursor('alone', undefined);
        expect(keys()).toEqual(['page']);
        await cache.writeQueryCursor('alone', 'j2');
        const store = instances.get('SillyTavern_QueryCache_tester');
        const setItem = jest.spyOn(store, 'setItem');
        await cache.writeQueryCursor('alone', 'j2');
        expect(setItem).not.toHaveBeenCalled();
        setItem.mockRestore();
    });
});
