import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { afterAll, test } from 'bun:test';

import { loadEngine } from '../engine/load.js';
import { testTmpdir } from '../tests/util/temp-run-root.js';
import { LibraryEngine, listsOf } from './library-engine.js';
import { FIELD, HISTORY_PICTURE_FIELD, LISTS, TYPE } from './library-codes.js';
import { hashGreetingText } from './greeting-ops.js';

const root = fs.mkdtempSync(path.join(testTmpdir(), 'st-library-lists-test-'));
const lib = await LibraryEngine.open(loadEngine().binding, path.join(root, 'store'));
afterAll(async () => {
    await lib.close();
    fs.rmSync(root, { recursive: true, force: true });
});

const cardOf = (/** @type {string} */ name, data = {}) => JSON.stringify({ spec: 'chara_card_v2', spec_version: '2.0', data: { name, description: `${name} is described.`, extensions: {}, ...data } });
const make = async (/** @type {string} */ name, /** @type {string[] | undefined} */ lists, data = {}) => (await lib.writeCard({ avatar: `${name}.png`, lists }, cardOf(name, data))).id;
const names = async (/** @type {any} */ within, params = {}) => {
    const found = /** @type {any} */ (await lib.query({ within, sortField: 'name', sortOrder: 'asc', includeHidden: true, ...params }));
    return { names: found.rows.map((/** @type {any} */ r) => r.item.name), total: found.total, hidden: found.hidden };
};

const ada = await make('Ada', undefined);
const bea = await make('Bea', [LISTS.personas]);
const cy = await make('Cy', [LISTS.characters, LISTS.personas]);
const trio = lib.nextId++;
await lib.store.commit([
    { kind: 'entityCreate', entity: trio, type: TYPE.history, key: 'trio', added: 5 },
    { kind: 'textValue', entity: trio, field: FIELD.name, text: 'Trio' },
    { kind: 'textValue', entity: trio, field: HISTORY_PICTURE_FIELD, text: 'gone.png' },
    { kind: 'fav', entity: trio, fav: true },
]);

test('each list shows and counts only its own, and a character in both comes up once', async () => {
    assert.deepEqual(await names({ characters: true }), { names: ['Ada', 'Cy'], total: 2, hidden: 0 });
    assert.deepEqual(await names({ personas: true }), { names: ['Bea', 'Cy'], total: 2, hidden: 0 });
    assert.deepEqual(await names({ characters: true, personas: true }), { names: ['Ada', 'Bea', 'Cy'], total: 3, hidden: 0 });
    assert.deepEqual(await names({ characters: true }, { search: 'bea' }), { names: [], total: 0, hidden: 2 });
    assert.deepEqual(await names({ personas: true }, { search: 'described' }), { names: ['Bea', 'Cy'], total: 2, hidden: 0 });
});

test('a history is a row of its own kind', async () => {
    const { rows } = /** @type {any} */ (await lib.query({ within: { histories: true }, sortField: 'name', sortOrder: 'asc' }));
    assert.deepEqual(rows.map((/** @type {any} */ r) => [r.type, r.id, r.fav, r.item.name, r.item.picture]), [['history', String(trio), true, 'Trio', 'gone.png']]);
    const [hashed] = await lib.hashRows([trio]);
    assert.deepEqual([hashed.type, hashed.id], ['history', String(trio)]);
});

test('putting a character in another list moves it at once, and it stays the same character', async () => {
    const id = await make('Dee', undefined);
    await lib.setLists(id, [LISTS.personas]);
    assert.deepEqual(listsOf(/** @type {any} */ (await lib.character(id))), [LISTS.personas]);
    assert.ok(!(await names({ characters: true })).names.includes('Dee'));
    assert.ok((await names({ personas: true })).names.includes('Dee'));
    await lib.setLists(id, [LISTS.characters]);
    assert.ok((await names({ characters: true })).names.includes('Dee'));
    assert.ok(!(await names({ personas: true })).names.includes('Dee'));
});

test('writing a card again keeps its lists and what else is its own', async () => {
    await lib.writeCard(bea, cardOf('Bea', { description: 'Changed.' }));
    assert.deepEqual(listsOf(/** @type {any} */ (await lib.character(bea))), [LISTS.personas]);
    const [card] = await lib.cards([bea]);
    assert.equal(/** @type {any} */ (card).data.description, 'Changed.');
});

test('a card\'s own lorebook becomes a linked one, and is in the card again when it is exported', async () => {
    const id = await make('Eve', undefined, { character_book: { name: 'Eve lore', entries: [{ id: 0, keys: ['garden'], content: 'A garden.', insertion_order: 1, enabled: true, extensions: {} }] } });
    const [{ world, book }] = /** @type {any} */ (await lib.cardWorlds([id]));
    assert.equal(world, 'Eve lore');
    assert.equal((await lib.entities([book]))[0]?.type, TYPE.book);
    const [plain] = /** @type {any[]} */ (await lib.cards([id]));
    assert.equal(plain.data.character_book, undefined);
    const [whole] = /** @type {any[]} */ (await lib.wholeCards([id]));
    assert.deepEqual(whole.data.character_book.entries.map((/** @type {any} */ e) => [e.keys, e.content]), [[['garden'], 'A garden.']]);

    const other = await make('Eve2', undefined, { character_book: { name: 'Eve lore', entries: [{ id: 0, keys: ['snake'], content: 'A snake.', insertion_order: 1, enabled: true, extensions: {} }] } });
    const [second] = /** @type {any} */ (await lib.cardWorlds([other]));
    assert.notEqual(second.book, book, 'another card\'s lorebook of that name is another lorebook');
});

test('unlinking a lorebook leaves it in the library', async () => {
    const [id] = await lib.ids(TYPE.character, ['Eve.png']);
    const [{ book }] = /** @type {any} */ (await lib.cardWorlds([/** @type {bigint} */ (id)]));
    await lib.linkBook(/** @type {bigint} */ (id), null);
    assert.equal(/** @type {any} */ (await lib.cardWorlds([/** @type {bigint} */ (id)]))[0].book, null);
    assert.equal((await lib.entities([book]))[0]?.type, TYPE.book);
});

test('greetings are edited by the character\'s id', async () => {
    const id = await make('Flo', undefined, { first_mes: 'Hello.', alternate_greetings: ['Hi.'] });
    const { greetings } = await lib.greetingModel(id);
    assert.deepEqual(greetings.map(g => g.text), ['Hello.', 'Hi.']);
    const done = await lib.editGreeting(id, greetings[1].id, hashGreetingText('Hi.'), 'Hi there.');
    assert.equal(done.ok, true);
    assert.equal((await lib.readGreeting(id, greetings[1].id))?.text, 'Hi there.');
    assert.equal((await lib.editGreeting(id, greetings[1].id, hashGreetingText('Hi.'), 'Hey.')).ok, false, 'edited since it was read');
    assert.equal((await lib.editGreeting(ada + 100000n, 0, 0, 'x')).ok, false);
});

test('an item in the bin is in no list and is not found', async () => {
    const id = await make('Gus', undefined);
    await lib.store.commit([{ kind: 'binned', entity: id, time: 1 }]);
    assert.equal(await lib.character(id), null);
    assert.ok(!(await names({ characters: true })).names.includes('Gus'));
    assert.deepEqual(await lib.rows([id, cy]).then(rows => rows.map(r => r?.item.name ?? null)), [null, 'Cy']);
});
