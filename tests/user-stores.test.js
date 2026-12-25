import { describe, test, expect, beforeAll, afterEach } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';

import { USER_DIRECTORY_TEMPLATE } from '../src/constants.js';
import { TYPE } from '../src/library-codes.js';
import { testTmpdir } from './util/temp-run-root.js';

/** @type {any} */
let engine;
/** @type {typeof import('../src/user-stores.js')} */
let stores;
/** @type {string[]} */
const dirs = [];

beforeAll(async () => {
    engine = (await import('../engine/load.js')).loadEngine().binding;
    stores = await import('../src/user-stores.js');
    stores.setStoreEngine(() => engine);
});

afterEach(async () => {
    await stores.closeUserStores();
    for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function tempRoot() {
    const dir = fs.mkdtempSync(path.join(testTmpdir(), 'user-stores-'));
    dirs.push(dir);
    return dir;
}

describe('userStore', () => {
    test('returns one store per root, marked tags_seed_pending when new', async () => {
        const root = path.join(tempRoot(), 'u');
        fs.mkdirSync(root);
        const first = stores.userStore({ root });
        expect(stores.userStore({ root })).toBe(first);
        const s = await first;
        expect(s.handle).toBe('u');
        expect(await s.lib.store.meta(['tags_seed_pending'])).toEqual(['true']);
        await s.lib.tags.create({ id: 't1', name: 'One' });
        await stores.closeUserStores();
        const again = await stores.userStore({ root });
        expect(again).not.toBe(s);
        expect((await again.lib.tags.byIds(['t1'])).tags.map((/** @type {any} */ t) => t.name)).toEqual(['One']);
    });

    test('shares its store with engineStoreHere', async () => {
        const root = path.join(tempRoot(), 'u');
        fs.mkdirSync(root);
        const here = stores.engineStoreHere({ root });
        expect(stores.engineStoreHere({ root })).toBe(here);
        expect(here.worldBookSync(999_999n)).toBeNull();
        const s = await stores.userStore({ root });
        expect(await s.lib.store.meta(['tags_seed_pending'])).toEqual(['true']);
        const { book } = await s.lib.books.create('Shared', { entries: { 0: { content: 'one' } } });
        expect(here.worldBookSync(book).entries).toHaveLength(1);
    });

    test('serves lib, people and chats queries on the standard-user fixture', async () => {
        const root = path.join(tempRoot(), 'u');
        /** @type {any} */
        const directories = { root };
        for (const [k, v] of Object.entries(USER_DIRECTORY_TEMPLATE)) directories[k] = path.join(root, /** @type {string} */ (v));
        for (const d of Object.values(directories)) fs.mkdirSync(d, { recursive: true });
        const s = await stores.userStore(directories, 'u');
        await (await import('./standard-user.fixture.js')).buildStandardUser({ directories, store: s });
        const [alice, bob, cara] = /** @type {bigint[]} */ (await s.lib.ids(TYPE.character, ['Alice.png', 'Bob.png', 'Cara.png']));
        const [card] = /** @type {any[]} */ (await s.lib.cards([alice]));
        expect(card.data.name).toBe('Alice');
        const listed = async (/** @type {object} */ within) => (await s.lib.query({ within, sortField: 'name', sortOrder: 'asc', limit: 50 })).rows;
        const row = (/** @type {any[]} */ rows, /** @type {bigint} */ id) => rows.find(r => r.id === String(id));
        const characters = await listed({ characters: true });
        expect(row(characters, alice).date_last_chat).toBeGreaterThan(0);
        expect(row(characters, alice).chat_size).toBeGreaterThan(0);
        expect(row(characters, alice).item.chat_size).toBe(row(characters, alice).chat_size);
        expect(row(characters, cara)).toMatchObject({ date_last_chat: 0, chat_size: 0 });
        const hashes = (await s.lib.query({ sortField: 'name', sortOrder: 'asc', limit: 50, includeHashes: true })).hashRows;
        expect(row(hashes, alice).chat_size).toBe(row(characters, alice).chat_size);
        const histories = await listed({ histories: true });
        const party = histories.find((/** @type {any} */ r) => r.item.name === 'Party');
        expect(party).toBeDefined();
        const find = (/** @type {object} */ q) => s.lib.findCharacters(q);
        expect(await find({ name: 'alice' })).toEqual({ ids: [alice], capped: false });
        expect(await find({ name: 'alice', insensitive: false })).toEqual({ ids: [], capped: false });
        expect(await find({ name: 'Bob' })).toEqual({ ids: [bob], capped: false });
        expect(await find({ name: 'Alice', tags: ['Blue'] })).toEqual({ ids: [], capped: false });
        expect(await find({ tags: ['Red'] })).toEqual({ ids: [alice, bob], capped: false });
        expect(await find({ tags: ['Nope'] })).toEqual({ ids: [], capped: false });
        const { id: dee } = await s.lib.writeCard({ avatar: 'Dee.png' }, JSON.stringify({ name: 'Dee', data: { name: 'Dee', tags: [' red ', 'ROOT', 'Fresh', 'fresh'] } }));
        const seeded = await s.lib.tags.seedCardTags(dee);
        expect(seeded.tagDefinitions.map(t => t.name)).toEqual(['Red', 'Fresh']);
        expect(seeded.tagIds[0]).toBe('tag-red');
        expect((await s.lib.tags.tagIdsFor([dee]))[String(dee)].sort()).toEqual([...seeded.tagIds].sort());
        expect((await s.lib.tags.seedCardTags(dee)).tagIds).toEqual(seeded.tagIds);
        const all = await s.lib.changes(0, 1000);
        const upserts = (/** @type {string} */ type) => all.changes.filter(c => c.op === 'upsert' && c.type === type).map(c => c.id).sort();
        expect(upserts('character')).toEqual([alice, bob, cara, dee].map(String).sort());
        expect(upserts('history')).toEqual(histories.map((/** @type {any} */ r) => r.id).sort());
        expect(all).toMatchObject({ truncated: false, hasMore: false });
        await s.lib.setFav(bob, false);
        const after = await s.lib.changes(all.seq, 1000);
        expect(after.changes).toEqual([{ id: String(bob), type: 'character', op: 'upsert' }]);
        expect(after.seq).toBeGreaterThan(all.seq);
        expect((await s.lib.changes(after.seq, 1000)).changes).toEqual([]);
        await s.lib.setLocalImportMtime('/in/a.png', 5.5, alice);
        await s.lib.setLocalImportMtime('/in/b.png', 6);
        const end = s.lib.store.durableEnd();
        await s.lib.setLocalImportMtime('/in/b.png', 6);
        expect(s.lib.store.durableEnd()).toBe(end);
        expect([...await s.lib.localImportMtimes(['/in/a.png', '/in/b.png', '/in/c.png'])]).toEqual([['/in/a.png', 5.5], ['/in/b.png', 6]]);
        expect(await s.lib.localImportPathsAfter('/in/a.png', 10)).toEqual(['/in/b.png']);
        await s.lib.setLocalImportSkip('/in/n.txt', 1, 'not a card');
        expect(await s.lib.localImportSkip('/in/n.txt')).toEqual({ mtimeMs: 1, reason: 'not a card' });
        await s.lib.clearLocalImportSkip('/in/n.txt');
        expect(await s.lib.localImportSkip('/in/n.txt')).toBeNull();
        await s.lib.clearLocalImportMtime('/in/b.png');
        const tree = BigInt(party.id);
        expect((await s.chats.bookmarks({ tree, limit: 50 })).rows.length).toBe(3);
        expect((await s.people.speakers([alice])).get(alice)).toMatchObject({ name: 'Alice', avatar: 'Alice.png' });
        const actor = { user: 'u', session: null };
        expect((await s.chats.hold({ tree, at: null, set: { unnamed: true }, actor })).ok).toBe(true);
        expect((await s.chats.stateAt({ tree, at: null })).state).toMatchObject({ unnamed: true });
        expect(await s.chats.deleteStart({ tree, actor })).toEqual({ ok: true, item: { entity: party.id } });
        expect((await listed({ histories: true })).map((/** @type {any} */ r) => r.id)).not.toContain(party.id);
        expect((await s.lib.changes(after.seq, 1000)).changes).toContainEqual({ id: party.id, type: 'history', op: 'delete' });
        await stores.resumeStoreWork([{ root }]);
    });
});
