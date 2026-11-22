import { describe, test, expect, jest, beforeAll, beforeEach, afterEach } from '@jest/globals';

jest.unstable_mockModule('../public/scripts/request-headers.js', () => ({
    getRequestHeaders: () => ({ 'Content-Type': 'application/json' }),
}));

/** @type {typeof import('../public/scripts/group-store.js')} */
let groupStore;

beforeAll(async () => {
    groupStore = await import('../public/scripts/group-store.js');
});

const originalFetch = globalThis.fetch;
/** @type {Map<string, object>} */
let served;
/** @type {[string, any][]} */
let fetches;

beforeEach(() => {
    jest.useFakeTimers();
    for (const group of [...groupStore.groups]) groupStore.groupsStore.remove(group.id);
    served = new Map();
    fetches = [];
    globalThis.fetch = jest.fn(async (url, options) => {
        const body = JSON.parse(options.body);
        fetches.push([url, body]);
        if (url === '/api/groups/batch') {
            return { ok: true, status: 200, json: async () => body.ids.filter(id => served.has(id)).map(id => structuredClone(served.get(id))) };
        }
        if (url === '/api/characters/find') {
            const found = [...served.values()].filter(group => group.name === body.name).map(group => group.id);
            return { ok: true, status: 200, json: async () => ({ ids: found }) };
        }
        return { ok: false, status: 404 };
    });
});

afterEach(() => {
    globalThis.fetch = originalFetch;
    jest.useRealTimers();
});

const cachedIds = () => groupStore.groups.map(group => group.id).sort();

describe('group cache', () => {
    test('fetches only uncached groups in one request', async () => {
        served.set('g1', { id: 'g1', name: 'One' });
        served.set('g2', { id: 'g2', name: 'Two' });
        groupStore.groupsStore.create({ id: 'g0', name: 'Zero' });

        const cachedGroups = await groupStore.getGroups(['g0', 'g1', 'g2', 'gone']);

        expect(fetches).toEqual([['/api/groups/batch', { ids: ['g1', 'g2', 'gone'] }]]);
        expect([...cachedGroups.keys()].sort()).toEqual(['g0', 'g1', 'g2']);
        expect(cachedIds()).toEqual(['g0', 'g1', 'g2']);
        expect(cachedGroups.get('g1')).toBe(groupStore.groupsStore.get('g1'));

        fetches = [];
        await groupStore.getGroups(['g1']);
        expect(fetches).toEqual([]);
    });

    test('does not cache rows fetched for display', async () => {
        served.set('g1', { id: 'g1', name: 'One' });

        const rows = await groupStore.getGroupRows(['g1']);

        expect(rows.get('g1')).toEqual({ id: 'g1', name: 'One' });
        expect(cachedIds()).toEqual([]);
    });

    test('drops an unreferenced cached group after another is cached', async () => {
        served.set('g1', { id: 'g1' });
        served.set('g2', { id: 'g2' });
        const stop = groupStore.retainCachedGroups(() => ['g1', null, undefined]);
        try {
            await groupStore.getGroups(['g1', 'g2']);
            expect(cachedIds()).toEqual(['g1', 'g2']);

            jest.advanceTimersByTime(2000);

            expect(cachedIds()).toEqual(['g1']);
        } finally {
            stop();
        }
    });

    test('finds a group by name on the server, not in the cache', async () => {
        served.set('g7', { id: 'g7', name: 'Party' });
        groupStore.groupsStore.create({ id: 'g1', name: 'Held' });

        expect(await groupStore.findGroupByName('Party')).toBe('g7');
        expect(await groupStore.findGroupByName('Held')).toBe(null);
        expect(fetches).toEqual([
            ['/api/characters/find', { type: 'group', name: 'Party' }],
            ['/api/characters/find', { type: 'group', name: 'Held' }],
        ]);
    });
});
