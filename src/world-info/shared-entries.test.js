import { afterAll, beforeEach, describe, expect, test } from 'bun:test';

import { convertCharacterBook } from './card-book-entries.js';
import { lorebookLibrary } from './test-lorebooks.js';

const { lib, lorebook, close } = await lorebookLibrary('shared-entries-');
afterAll(close);
const { books } = lib;
const actor = { user: 'u', session: 's' };

/** @type {{ book: bigint, places: bigint[], entries: bigint[] }} */
let coast;
/** @type {{ book: bigint, places: bigint[], entries: bigint[] }} */
let trade;
let made = 0;

// Both have the pier; only the coast has the dune.
beforeEach(async () => {
    made++;
    coast = await lorebook(`Coast ${made}`, [{ key: ['pier'], comment: 'Pier', content: 'Old.', order: 1 }, { key: ['dune'], comment: 'Dune', content: 'Long.', order: 1 }]);
    trade = await lorebook(`Trade ${made}`, [coast.entries[0], { key: ['rope'], comment: 'Rope', content: 'Tarred.', order: 1 }]);
});

const contentsOf = async (/** @type {bigint} */ book) => Object.values(/** @type {any} */ (await books.read(book)).entries).map(entry => entry.content);
const write = (/** @type {string} */ content) => (/** @type {any} */ entry) => ({ ...entry, content });
const undoOf = (/** @type {any} */ done) => done.undo;

describe('an entry in several lorebooks', () => {
    test('says where else it is', async () => {
        const [pier] = await books.describeEntries([coast.entries[0]]);
        expect(pier?.books).toEqual([
            { id: String(coast.book), name: `Coast ${made}`, place: String(coast.places[0]) },
            { id: String(trade.book), name: `Trade ${made}`, place: String(trade.places[0]) },
        ]);
    });

    test('edited everywhere, and undone', async () => {
        const done = await books.editEntryById(coast.book, coast.places[0], write('New.'), actor, null, 'everywhere');
        expect(await contentsOf(trade.book)).toEqual(['New.', 'Tarred.']);
        await books.undoEdit(coast.book, coast.places[0], undoOf(done), actor);
        expect([await contentsOf(coast.book), await contentsOf(trade.book)]).toEqual([['Old.', 'Long.'], ['Old.', 'Tarred.']]);
    });

    test('edited only here it becomes an entry of its own with the same history, and undoing gives the shared one back', async () => {
        const done = await books.editEntryById(coast.book, coast.places[0], write('Ours.'), actor, null, 'here');
        expect([await contentsOf(coast.book), await contentsOf(trade.book)]).toEqual([['Ours.', 'Long.'], ['Old.', 'Tarred.']]);
        await books.undoEdit(coast.book, coast.places[0], undoOf(done), actor);
        expect(await contentsOf(coast.book)).toEqual(['Old.', 'Long.']);
        await books.editEntryById(trade.book, trade.places[0], write('Shared again.'), actor, null, 'everywhere');
        expect(await contentsOf(coast.book)).toEqual(['Shared again.', 'Long.']);
    });

    test('an edit made only here is not undone over a later one', async () => {
        const done = await books.editEntryById(coast.book, coast.places[0], write('Ours.'), actor, null, 'here');
        await books.editEntryById(coast.book, coast.places[0], write('Ours, later.'), actor, null, 'everywhere');
        expect(await books.undoEdit(coast.book, coast.places[0], undoOf(done), actor)).toHaveProperty('rejected');
        expect(await contentsOf(coast.book)).toEqual(['Ours, later.', 'Long.']);
    });

    test('undoing keeps what was changed in another field since', async () => {
        const done = await books.editEntryById(coast.book, coast.places[0], write('New.'), actor);
        await books.editEntryById(coast.book, coast.places[0], entry => ({ ...entry, comment: 'The pier' }), actor);
        await books.undoEdit(coast.book, coast.places[0], undoOf(done), actor);
        const entry = /** @type {any} */ (await books.read(coast.book)).entries[0];
        expect([entry.content, entry.comment]).toEqual(['Old.', 'The pier']);
    });

    test('taken out of one lorebook it stays in the other', async () => {
        const set = await books.newDeleteSet();
        expect(await books.removeEntry(coast.book, coast.places[0], 'takeOut', actor, set)).toMatchObject({ binned: false });
        expect([await contentsOf(coast.book), await contentsOf(trade.book)]).toEqual([['Long.'], ['Old.', 'Tarred.']]);
        await books.restoreSet(coast.book, set, actor);
        expect(await contentsOf(coast.book)).toEqual(['Old.', 'Long.']);
    });

    test('taken out of its last lorebook it goes to the bin', async () => {
        expect(await books.removeEntry(coast.book, coast.places[1], 'takeOut', actor)).toMatchObject({ binned: true });
        expect(await contentsOf(coast.book)).toEqual(['Old.']);
        await books.restoreIn(coast.book, coast.places[1], actor);
        expect(await contentsOf(coast.book)).toEqual(['Old.', 'Long.']);
    });

    test('deleted it is gone everywhere, and comes back everywhere', async () => {
        const set = await books.newDeleteSet();
        expect(await books.removeEntry(coast.book, coast.places[0], 'delete', actor, set)).toMatchObject({ binned: true });
        expect([await contentsOf(coast.book), await contentsOf(trade.book)]).toEqual([['Long.'], ['Tarred.']]);
        await books.restoreSet(coast.book, set, actor);
        expect([await contentsOf(coast.book), await contentsOf(trade.book)]).toEqual([['Old.', 'Long.'], ['Old.', 'Tarred.']]);
    });

    test('put in another lorebook it is the same entry there, and undoing takes it out', async () => {
        const put = /** @type {{ entry: bigint }} */ (await books.putIn(coast.book, coast.places[1], trade.book, { takeOut: false }, actor));
        await books.editEntryById(trade.book, put.entry, write('Longer.'), actor);
        expect(await contentsOf(coast.book)).toEqual(['Old.', 'Longer.']);
        expect(await books.putIn(coast.book, coast.places[1], trade.book, { takeOut: false }, actor)).toHaveProperty('rejected');
        await books.undoPutIn(trade.book, put.entry, null, actor);
        expect([await contentsOf(coast.book), await contentsOf(trade.book)]).toEqual([['Old.', 'Longer.'], ['Old.', 'Tarred.']]);
    });

    test('moved, and moved back', async () => {
        const set = await books.newDeleteSet();
        const put = /** @type {{ entry: bigint }} */ (await books.putIn(coast.book, coast.places[1], trade.book, { takeOut: true, set }, actor));
        expect([await contentsOf(coast.book), await contentsOf(trade.book)]).toEqual([['Old.'], ['Old.', 'Tarred.', 'Long.']]);
        await books.undoPutIn(trade.book, put.entry, { book: coast.book, set }, actor);
        expect([await contentsOf(coast.book), await contentsOf(trade.book)]).toEqual([['Old.', 'Long.'], ['Old.', 'Tarred.']]);
    });
});

describe('many entries at once', () => {
    const all = { selected: { world: /** @type {const} */ (true) }, except: [] };

    test('edited only here, the other lorebook keeps its own', async () => {
        await books.startBulk(coast.book, all, { set: { order: 7 }, scope: 'here' }, 100, actor);
        await books.jobs.settled();
        const orders = async (/** @type {bigint} */ book) => Object.values(/** @type {any} */ (await books.read(book)).entries).map(entry => entry.order);
        expect([await orders(coast.book), await orders(trade.book)]).toEqual([[7, 7], [1, 1]]);
        await books.startBulk(trade.book, all, { set: { order: 9 }, scope: 'everywhere' }, 100, actor);
        await books.jobs.settled();
        expect([await orders(coast.book), await orders(trade.book)]).toEqual([[7, 7], [9, 9]]);
    });

    test('put in another lorebook, one that is there already only once', async () => {
        await books.startBulk(coast.book, all, { putIn: String(trade.book) }, 100, actor);
        await books.jobs.settled();
        expect([await contentsOf(coast.book), await contentsOf(trade.book)]).toEqual([['Old.', 'Long.'], ['Old.', 'Tarred.', 'Long.']]);
    });

    test('moved, and moved back, except what was there before', async () => {
        const set = await books.newDeleteSet();
        await books.startBulk(coast.book, all, { moveToWorld: String(trade.book) }, 100, actor, set);
        await books.jobs.settled();
        expect([await contentsOf(coast.book), await contentsOf(trade.book)]).toEqual([[], ['Old.', 'Tarred.', 'Long.']]);
        await books.restoreSet(coast.book, set, actor);
        await books.jobs.settled();
        expect([await contentsOf(coast.book), await contentsOf(trade.book)]).toEqual([['Old.', 'Long.'], ['Old.', 'Tarred.']]);
    });

    test('taken out, and brought back', async () => {
        const set = await books.newDeleteSet();
        await books.startBulk(coast.book, all, { takeOut: true }, 100, actor, set);
        await books.jobs.settled();
        expect([await contentsOf(coast.book), await contentsOf(trade.book)]).toEqual([[], ['Old.', 'Tarred.']]);
        await books.restoreSet(coast.book, set, actor);
        await books.jobs.settled();
        expect(await contentsOf(coast.book)).toEqual(['Old.', 'Long.']);
    });
});

describe('the recycle bin', () => {
    test('a deleted lorebook comes back with its entries, beside one made meanwhile of its name', async () => {
        await books.delete(coast.book, actor);
        expect([await books.read(coast.book), await contentsOf(trade.book)]).toEqual([null, ['Old.', 'Tarred.']]);
        const { book: other } = await books.create(`Coast ${made}`, { entries: {} });
        expect(await books.undelete(coast.book)).toEqual({ choosers: [] });
        expect((await books.all()).filter(({ name }) => name === `Coast ${made}`).map(({ id }) => id)).toEqual([coast.book, other]);
        expect(await contentsOf(coast.book)).toEqual(['Old.', 'Long.']);
    });
});

describe('a card\'s lorebook', () => {
    const card = {
        name: 'Lamps',
        description: 'About lamps',
        scan_depth: 3,
        extensions: { of: 'someone' },
        entries: [
            { id: 4, keys: ['lamp'], secondary_keys: ['oil'], comment: 'Lamp', content: 'It burns.', constant: false, selective: true, insertion_order: 7, enabled: false, position: 'after_char', extensions: { position: 1, depth: 2, mine: 'kept' }, somebodys: 'own field' },
            { keys: ['wick'], content: 'It is short.' },
            { id: 4, keys: ['glass'], content: 'It is clear.', enabled: true },
        ],
    };

    test('an entry that doesn\'t say whether it is enabled is', () => {
        expect(Object.values(convertCharacterBook(card).entries).map(entry => entry.disable)).toEqual([true, false, false]);
    });

    test('an entry keeps its number unless it has none or it is taken', () => {
        expect(Object.entries(convertCharacterBook(card).entries).map(([uid, entry]) => [uid, entry.key])).toEqual([['4', ['lamp']], ['5', ['wick']], ['6', ['glass']]]);
    });

    test('becomes a lorebook of its name, can be renamed, and goes back into a card as it was', async () => {
        const { book: other } = await books.create('Lamps', { entries: {} });
        const added = await books.addCardBook(card, 'Lamps', (_book, records) => lib.store.commit(records), actor);
        expect([added.book === other, await books.nameOf(added.book)]).toEqual([false, 'Lamps']);
        expect(await books.rename(added.book, 'Lanterns')).toBe('ok');
        expect(await books.nameOf(other)).toBe('Lamps');
        const out = /** @type {any} */ (await books.cardBook(added.book));
        expect(out).toMatchObject({ name: 'Lanterns', description: 'About lamps', scan_depth: 3, extensions: { of: 'someone' } });
        expect(out.entries).toHaveLength(3);
        expect(out.entries[0]).toMatchObject(card.entries[0]);
        const again = await books.addCardBook(out, 'Again', (_book, records) => lib.store.commit(records), actor);
        expect((await books.cardBook(again.book))?.entries).toEqual(out.entries);
    });
});

test('puts many entries where there are gaps between the entry numbers', async () => {
    const from = await lorebook('Many', [{ content: 'a' }, { content: 'b' }]);
    const to = await lorebook('Gaps', [{ content: 'c' }, { content: 'd' }]);
    await books.putIn(to.book, to.places[0], from.book, { takeOut: true });
    expect(await books.startBulk(from.book, { selected: { world: true }, except: [] }, { putIn: String(to.book) }, 100)).toEqual({ unreachableLoops: [] });
    await books.jobs.settled();
    expect((await contentsOf(to.book)).sort()).toEqual(['a', 'b', 'c', 'd']);
});
