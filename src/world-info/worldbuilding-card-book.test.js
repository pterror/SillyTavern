import { afterAll, expect, test } from 'bun:test';

import { TYPE } from '../library-codes.js';
import { lorebookLibrary } from './test-lorebooks.js';
import { worldbuildingBulkPorts } from './worldbuilding-bulk.js';
import { worldbuildingEntryPorts } from './worldbuilding-entries.js';
import { worldbuildingWorldPorts } from './worldbuilding-worlds.js';

const { lib, placesOf, close } = await lorebookLibrary('worldbuilding-card-book-');
afterAll(close);

const user = /** @type {import('@st/server-ui').User} */ (/** @type {unknown} */ ({ handle: 'u', directories: { root: '' } }));
const who = { user, session: 's' };
const libOf = async () => lib;
const countTokens = async (/** @type {unknown} */ _user, /** @type {string[]} */ texts) => ({ counts: texts.map(text => text.length), key: 'test' });
const ports = {
    ...worldbuildingWorldPorts({ libOf, countTokens, userSetting: async () => undefined, stateUserSetting: async () => {}, booksChanged: async (_user, change) => change() }),
    ...worldbuildingEntryPorts({ libOf, countTokens, referencesOf: async () => { throw new Error('reads no references'); } }),
    ...worldbuildingBulkPorts({ libOf }),
};
await lib.store.commit([{ kind: 'entityCreate', entity: lib.nextId++, type: TYPE.user, key: 'u', added: 0 }]);

const cardBook = {
    name: 'Nia\'s notes',
    description: 'What Nia knows.',
    extensions: {},
    entries: [
        { id: 0, keys: ['inn', 'Lantern Inn'], secondary_keys: [], comment: 'Lantern Inn', content: 'An inn by the river.', enabled: true, insertion_order: 100, constant: false, selective: false, extensions: { position: 1, display_index: 0, probability: 80, custom: 'kept' }, use_regex: true },
        { id: 1, keys: ['river'], secondary_keys: [], comment: '', content: 'The river.', enabled: false, insertion_order: 50, constant: false, selective: false, extensions: { position: 1, display_index: 1 }, use_regex: true },
    ],
};

/**
 * @param {string} name
 * @param {Record<string, unknown>} [character_book]
 */
async function character(name, character_book = { ...cardBook, name: `${name}'s notes` }) {
    const card = { spec: 'chara_card_v2', spec_version: '2.0', data: { name, description: '', personality: '', scenario: '', first_mes: '', mes_example: '', tags: [], extensions: {}, character_book } };
    const { id } = await lib.writeCard({ avatar: `${name}.png` }, JSON.stringify(card));
    const book = /** @type {string} */ (await ports.characterBook(user, String(id)));
    return { id, book, place: async (/** @type {number} */ uid) => String((await placesOf(BigInt(book))).get(uid)) };
}

const exportedBook = async (/** @type {bigint} */ id) => /** @type {any} */ ((await lib.wholeCards([id]))[0]).data.character_book;

test('a card\'s lorebook is a world like any other', async () => {
    const { id, book } = await character('Nia');
    expect(await ports.readWorld(user, book)).toMatchObject({ id: book, name: 'Nia\'s notes', entries: 2, isGlobal: false, description: 'What Nia knows.' });
    expect((await ports.readWorlds(user)).map(world => world.id)).toEqual([book]);
    expect(await ports.renameWorld(who, book, 'Notes')).toBe('ok');
    expect(await ports.setGlobal(who, [{ book, isGlobal: true }])).toBe('ok');
    expect(await ports.characterBook(user, String(id))).toBe(book);
    expect((await exportedBook(id)).name).toBe('Notes');
    expect(await ports.duplicateWorld(who, book)).toHaveProperty('book');
});

test('a character without a lorebook, or something else, has no world', async () => {
    const { id } = await lib.writeCard({ avatar: 'Ivo.png' }, JSON.stringify({ spec: 'chara_card_v2', spec_version: '2.0', data: { name: 'Ivo', extensions: {} } }));
    expect(await ports.characterBook(user, String(id))).toBeNull();
    expect(await ports.characterBook(user, (await ports.readWorlds(user))[0].id)).toBeNull();
});

test('the exported card has what was changed in its world, in the card\'s own fields', async () => {
    const { id, book, place } = await character('Oda');
    const edit = async (/** @type {number} */ uid, /** @type {import('@st/worldbuilding/server').EntryEdit} */ change) => expect(await ports.editEntry(who, book, await place(uid), change, null, 'everywhere')).toHaveProperty('undo');
    await edit(0, { change: 'text', text: 'An inn by the bridge.' });
    await edit(0, { change: 'title', title: 'The Lantern' });
    await edit(0, { change: 'setKeyAs', key: 'Lantern Inn', as: 'name' });
    await edit(1, { change: 'settings', fields: { disable: false, order: 7, probability: 40 } });
    await ports.createEntry(who, book, { after: await place(1), name: 'Bridge', relation: null }, 100);

    const { entries } = await exportedBook(id);
    expect(entries[0]).toMatchObject({ ...cardBook.entries[0], comment: 'The Lantern', content: 'An inn by the bridge.', extensions: { ...cardBook.entries[0].extensions, names: ['Lantern Inn'] } });
    expect(entries[1]).toMatchObject({ ...cardBook.entries[1], enabled: true, insertion_order: 7, extensions: { display_index: 1, probability: 40 } });
    expect(entries[2]).toMatchObject({ id: 2, keys: ['Bridge'], enabled: true, extensions: { display_index: 2, names: ['Bridge'] } });
    for (const entry of entries) for (const field of ['key', 'uid', 'disable', 'order', 'displayIndex']) expect(entry).not.toHaveProperty(field);
});

test('relations and their order go with the card and come back with it', async () => {
    const { id, book, place } = await character('Una', {
        name: 'Una\'s notes', extensions: {}, entries: [0, 1, 2, 3].map(uid => ({ id: uid, keys: [`k${uid}`], content: `c${uid}`, enabled: true, insertion_order: 1, extensions: {} })),
    });
    const kind = /** @type {number} */ (await lib.books.createRelationKind(BigInt(book), 'is in'));
    const target = BigInt(await place(0));
    for (const uid of [3, 1, 2]) {
        expect(await lib.books.changeRelation(BigInt(book), { change: 'add', entry: BigInt(await place(uid)), kind, target, after: null, before: null, weak: false }, 100)).toHaveProperty('unreachableLoops');
    }
    const exported = await exportedBook(id);
    expect(exported.relationKinds).toEqual([{ id: kind, name: 'is in' }]);
    expect(exported.relationOrder).toEqual([{ kind, target: 0, entries: [3, 1, 2] }]);

    const again = await character('Una again', JSON.parse(JSON.stringify(exported)));
    expect((await exportedBook(again.id)).relationOrder).toEqual(exported.relationOrder);
});

test('many of its entries are changed at once, and put in another world', async () => {
    const { id, book } = await character('Pia');
    const other = /** @type {{ book: string }} */ (await ports.createWorld(who, 'Shared'));
    const all = { book, base: /** @type {const} */ ('matching'), filter: null, except: [] };
    expect(await ports.startBulk(who, all, { set: { order: 3 }, scope: 'everywhere' }, 100)).toEqual({ unreachableLoops: [] });
    expect(await ports.startBulk(who, all, { putIn: other.book }, 100)).toEqual({ unreachableLoops: [] });
    await lib.books.jobs.settled();
    expect((await exportedBook(id)).entries.map((/** @type {any} */ entry) => entry.insertion_order)).toEqual([3, 3]);
    expect((await ports.readWorld(user, other.book))?.entries).toBe(2);
});

test('a deleted lorebook leaves the card without one until it is restored', async () => {
    const { id, book } = await character('Rho');
    expect(await ports.deleteWorld(who, book)).toBe('ok');
    expect([await ports.characterBook(user, String(id)), await exportedBook(id)]).toEqual([null, undefined]);
    expect(await ports.deleteWorld(who, book)).toBe('missing');
    expect(await ports.restoreWorld(who, book)).toBe('ok');
    expect(await ports.characterBook(user, String(id))).toBe(book);
    expect((await exportedBook(id)).entries).toHaveLength(2);
});
