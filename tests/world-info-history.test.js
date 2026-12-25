import { describe, test, expect, beforeAll, beforeEach, afterEach } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';
import { testTmpdir } from './util/temp-run-root.js';

/** @type {typeof import('../src/library-engine.js')} */
let lib;
/** @type {any} */
let engine;
/** @type {import('../src/library-engine.js').LibraryEngine} */
let library;
/** @type {import('../src/world-info-engine.js').WorldInfoEngine} */
let books;
/** @type {string} */
let dir;

const CONTENT = 104;
const ORDER = 110;

const ALICE = { user: 'alice', session: 'tab-1' };

beforeAll(async () => {
    lib = await import('../src/library-engine.js');
    const { loadEngine } = await import('../engine/load.js');
    engine = loadEngine().binding;
});

beforeEach(async () => {
    dir = fs.mkdtempSync(path.join(testTmpdir(), 'st-world-info-history-test-'));
    library = await lib.LibraryEngine.open(engine, path.join(dir, 'store'));
    books = library.books;
});

afterEach(async () => {
    await library.close();
    fs.rmSync(dir, { recursive: true, force: true });
});

/** @returns {Promise<bigint>} */
async function makeBook() {
    const { book } = await books.write('b', {
        entries: {
            0: { uid: 0, key: ['dragon'], content: 'A dragon sleeps under the hill.', order: 100, displayIndex: 0 },
            1: { uid: 1, key: ['knight'], content: 'The knight keeps watch.', order: 100, displayIndex: 1 },
        },
    }, ALICE);
    return book;
}

/**
 * @param {bigint} book
 * @param {string} uid
 */
async function listed(book, uid) {
    const found = (await books.listed(book)).find(({ key }) => key === uid);
    if (!found) throw new Error(`no entry ${uid}`);
    return found;
}

/**
 * @param {bigint} entity
 * @param {number | null} field
 */
async function changesOf(entity, field) {
    return (await library.store.worldQuery('history', { entity, field, limit: 50 })).changes;
}

describe('WorldInfoEngine history', () => {
    test('history records user, session and time per write', async () => {
        const book = await makeBook();
        const { place, entity: { id } } = await listed(book, '0');
        const before = Date.now();
        const edit = (/** @type {object} */ change, /** @type {any} */ actor) => books.editEntryById(book, place, current => ({ ...current, ...change }), actor);
        await edit({ content: 'A dragon sleeps under the old hill.' }, ALICE);
        await edit({ order: 101 }, { user: 'bob', session: 'none' });
        const content = await changesOf(id, CONTENT);
        expect(content.map((/** @type {any} */ c) => c.kind)).toEqual(['edit', 'set']);
        const [edited, set] = content;
        expect(edited.user).toBe(set.user);
        expect(edited.session).not.toBeNull();
        expect(edited.session).toBe(set.session);
        expect(edited.time).toBeGreaterThanOrEqual(before);
        const order = await changesOf(id, ORDER);
        expect(order).toHaveLength(2);
        expect(order[0].session).toBeNull();
        expect(order[0].user).not.toBe(edited.user);
        const value = (/** @type {number} */ field, /** @type {bigint} */ change) => library.store.worldQuery('historyValue', { entity: id, field, id: change });
        expect(await value(ORDER, order[1].id)).toEqual({ json: true, value: '100' });
        expect(await value(CONTENT, set.id)).toEqual({ json: false, value: 'A dragon sleeps under the hill.' });
        await edit({}, ALICE);
        expect(await changesOf(id, CONTENT)).toHaveLength(2);
    });

    for (const { why, how, elsewhere, made, back } of /** @type {const} */ ([
        { why: 'an entry in the bin keeps its number', how: 'delete', elsewhere: false, made: '2', back: 1 },
        { why: 'an entry taken out of its only lorebook keeps its number', how: 'takeOut', elsewhere: false, made: '2', back: 1 },
        { why: 'an entry still in another lorebook comes back under the next free number', how: 'takeOut', elsewhere: true, made: '1', back: 2 },
    ])) {
        test(why, async () => {
            const book = await makeBook();
            if (elsewhere) {
                const { book: other } = await books.write('other', { entries: {} }, ALICE);
                await books.putIn(book, (await listed(book, '1')).place, other, { takeOut: false }, ALICE);
            }
            const { place } = await listed(book, '1');
            const read = async () => /** @type {any} */ (await books.readById(book)).entries;
            const was = (await read())[1];
            const remove = async () => expect(typeof await books.removeEntry(book, place, how, ALICE)).toBe('object');
            await remove();
            expect(Object.keys(await read())).toEqual(['0']);
            expect(await books.restoreIn(book, place, ALICE)).toEqual({ unreachableLoops: [] });
            expect((await read())[1]).toEqual(was);
            expect(Object.keys(await read())).toEqual(['0', '1']);
            await remove();
            expect(await books.createEntryIn(book, { after: null, entry: {}, relation: null }, 100, ALICE)).toMatchObject({ uid: made });
            await books.restoreIn(book, place, ALICE);
            expect((await read())[back]).toEqual({ ...was, uid: back });
            expect(await books.restoreIn(book, place, ALICE)).toBe('no entry');
        });
    }
});
