import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { afterAll, test } from 'bun:test';

import { emptyUser, writeLibraryCard } from '../tests/converted-user.fixture.js';
import { deleteCharacters, deletedPictures, emptyBin, emptyFromBin, insideBin, isDeletedPicture, listBin, restoreFromBin } from './bin.js';
import { MODE, newSessionKey } from './chat-engine.js';
import { says } from './chat-test-library.js';
import { presentJson, presentKey } from './held.js';
import { FIELD, TYPE } from './library-codes.js';

const user = await emptyUser('st-bin-test-');
afterAll(() => user.close());
const { store, directories } = user;
const { lib, chats } = store;
const actor = { user: 'u', session: null };
const PNG = fs.readFileSync(path.join(import.meta.dirname, '../public/img/ai4.png'));

const make = (/** @type {string} */ name) => writeLibraryCard(user, `${name}.png`, JSON.stringify({ spec: 'chara_card_v2', spec_version: '2.0', data: { name, description: '', extensions: {} } }), PNG);
const picture = (/** @type {string} */ name) => path.join(directories.characters, `${name}.png`);
const there = async (/** @type {bigint} */ id) => (await lib.character(id)) !== null;
let nextMessage = 1000n;

/**
 * A history with a message by each of `speakers`, who are present from its start.
 * @param {bigint[]} speakers
 * @param {string} [name]
 * @returns {Promise<{ history: bigint, messages: bigint[] }>}
 */
async function chat(speakers, name) {
    const history = lib.nextId++;
    const messages = speakers.map(() => nextMessage++);
    /** @type {object[]} */
    const records = [];
    const { user: by } = await chats.actorIds(actor, records);
    await lib.store.commit([
        ...records,
        { kind: 'entityCreate', entity: history, type: TYPE.history, key: `h${history}`, added: 1 },
        ...(name === undefined ? [] : [{ kind: 'textValue', entity: history, field: FIELD.name, text: name }]),
        ...[...new Set(speakers)].map((id, i) => ({ kind: 'stateChange', id: chats.next.change++, tree: history, time: 1, author: 0, key: presentKey(id), value: presentJson(i, false), user: by })),
        ...speakers.map((speaker, i) => ({ kind: 'messageAppend', id: messages[i], owner: history, speaker, time: 1, text: `Message ${messages[i]}`, flags: 0, user: by, ...(i === 0 ? {} : { parent: messages[i - 1] }) })),
    ]);
    return { history, messages };
}

const histories = async (/** @type {bigint[]} */ ids) => (await lib.entities(ids)).map(e => Boolean(e && !e.binned));

test('a deleted character takes along the chats that only it is in, and comes back with them', async () => {
    const [ann, bea] = [await make('Ann'), await make('Bea')];
    const own = await chat([ann], 'A walk');
    const shared = await chat([ann, bea]);
    const done = await deleteCharacters(store, directories, [ann], { actor });
    assert.deepEqual(done, { histories: [own.history] });
    assert.equal(await there(ann), false);
    assert.deepEqual(await histories([own.history, shared.history]), [false, true]);

    const [item, ...others] = await listBin(store, { limit: 10 });
    assert.equal(others.length, 0);
    assert.deepEqual([item.thing, item.kind, item.name, item.inside], [{ entity: String(ann) }, 'character', 'Ann', { history: 1 }]);
    assert.ok(item.bytes > 0);
    const inside = await insideBin(store, { entity: ann }, { limit: 10 });
    assert.deepEqual(inside?.map(({ kind, name, people }) => [kind, name, people]), [['history', 'A walk', ['Ann']]]);

    assert.equal(await restoreFromBin(store, { entity: ann }), 'ok');
    assert.equal(await there(ann), true);
    assert.deepEqual(await histories([own.history, shared.history]), [true, true]);
    assert.deepEqual(await listBin(store, { limit: 10 }), []);
    assert.deepEqual(await deletedPictures(lib), {});
    assert.equal(await restoreFromBin(store, { entity: ann }), 'gone');
    assert.equal(await insideBin(store, { entity: ann }, { limit: 10 }), null);
});

test('characters deleted together take along the chats that only they share', async () => {
    const [cy, dee] = [await make('Cy'), await make('Dee')];
    const both = await chat([cy, dee]);
    assert.deepEqual(await deleteCharacters(store, directories, [cy, dee, cy], { actor }), { histories: [both.history] });
    assert.deepEqual((await listBin(store, { limit: 10 })).map(item => item.name).sort(), ['Cy', 'Dee']);
    assert.deepEqual(await deleteCharacters(store, directories, [cy], { actor }), { missing: [cy] });
    await emptyBin(store, directories);
    assert.deepEqual(await listBin(store, { limit: 10 }), []);
    assert.deepEqual(await lib.entities([cy, dee, both.history]), [null, null, null]);
});

test('image files go when the bin is emptied, except where a chat that stays shows them', async () => {
    const [eve, flo, gus, hal] = [await make('Eve'), await make('Flo'), await make('Gus'), await make('Hal')];
    const { history } = await chat([eve, hal]);
    await chat([flo, hal]);
    await deleteCharacters(store, directories, [eve], { actor });
    await deleteCharacters(store, directories, [flo], { keepPictures: false, actor });
    await deleteCharacters(store, directories, [gus], { actor });
    const files = () => ['Eve', 'Flo', 'Gus'].map(name => fs.existsSync(picture(name)));
    assert.deepEqual(files(), [true, true, true]);
    assert.ok(isDeletedPicture((await deletedPictures(lib))['Eve.png'], fs.statSync(picture('Eve'))));
    await emptyBin(store, directories);
    assert.deepEqual(files(), [true, false, false]);
    assert.deepEqual(Object.keys(await deletedPictures(lib)), ['Eve.png']);

    await lib.store.commit([{ kind: 'binned', entity: history, time: 5 }]);
    assert.equal(await emptyFromBin(store, directories, { entity: history }), true);
    assert.deepEqual(files(), [false, false, false], 'the last chat that showed it is gone');
});

test('a file put in the place of a deleted character\'s picture is not deleted', async () => {
    const ivy = await make('Ivy');
    await deleteCharacters(store, directories, [ivy], { actor });
    fs.writeFileSync(picture('Ivy'), Buffer.concat([PNG, Buffer.from('another')]));
    await emptyBin(store, directories);
    assert.equal(fs.existsSync(picture('Ivy')), true);
});

test('a character whose file name was taken comes back under another', async () => {
    const jay = await make('Jay');
    await deleteCharacters(store, directories, [jay], { actor });
    const second = await make('Jay');
    assert.equal(await restoreFromBin(store, { entity: jay }), 'ok');
    const [first, now] = await lib.avatars([jay, second]);
    assert.equal(now, 'Jay.png');
    assert.notEqual(first, 'Jay.png');
});

test('a line has the start of its text and whose chat it is, and goes with the line around it', async () => {
    const [kim, lea] = [await make('Kim'), await make('Lea')];
    const { history, messages } = await chat([kim, lea, kim]);
    await lib.store.commit([{ kind: 'binned', message: messages[2], time: 1 }]);
    await lib.store.commit([{ kind: 'binned', message: messages[1], time: 2 }]);
    const items = await listBin(store, { limit: 10 });
    assert.deepEqual(items.map(({ thing, kind, people, start }) => [thing, kind, people, start]), [
        [{ message: String(messages[1]) }, 'line', ['Kim', 'Lea'], `Message ${messages[1]}`],
        [{ message: String(messages[2]) }, 'line', ['Kim', 'Lea'], `Message ${messages[2]}`],
    ]);
    const [second] = await listBin(store, { after: items[0].cursor, limit: 1 });
    assert.deepEqual(second.thing, items[1].thing);
    assert.equal(await restoreFromBin(store, { message: messages[2] }), 'inside');
    assert.equal(await emptyFromBin(store, directories, { message: messages[1] }), true);
    assert.deepEqual(await listBin(store, { limit: 10 }), []);
    assert.deepEqual(await histories([history]), [true]);
});

test('a history goes with the lines deleted from it before', async () => {
    const { history, messages } = await chat([await make('Mia'), await make('Ned')]);
    await lib.store.commit([{ kind: 'binned', message: messages[1], time: 1 }]);
    await lib.store.commit([{ kind: 'binned', entity: history, time: 2 }]);
    assert.equal(await emptyFromBin(store, directories, { entity: history }), true);
    assert.deepEqual(await listBin(store, { limit: 10 }), []);
});

test('a lorebook comes back beside one that got its name meanwhile, and has the links made to the name', async () => {
    const { book } = await lib.books.create('Lore', { entries: {} });
    await lib.store.commit([{ kind: 'binned', entity: book, time: 1 }]);
    const { id: linking } = await lib.writeCard({ avatar: 'linking.png' }, JSON.stringify({ spec: 'chara_card_v2', data: { name: 'L', extensions: { world: 'Lore' } } }));
    const [item] = await listBin(store, { limit: 1 });
    assert.deepEqual([item.kind, item.name], ['lorebook', 'Lore']);
    assert.equal(await restoreFromBin(store, { entity: book }), 'ok');
    assert.equal((await lib.cardWorlds([linking]))[0]?.book, book);

    await lib.store.commit([{ kind: 'binned', entity: book, time: 2 }]);
    const { book: other } = await lib.books.create('Lore', { entries: {} });
    assert.equal(await restoreFromBin(store, { entity: book }), 'ok');
    assert.deepEqual((await lib.books.all()).filter(({ name }) => name === 'Lore').map(({ id }) => id), [book, other]);
    assert.equal(await restoreFromBin(store, { entity: book }), 'gone');
});

/**
 * A new chat with one character, written to as a tab does.
 * @param {string} name
 */
async function talk(name) {
    const speaker = await make(name);
    const by = { user: 'u', session: newSessionKey() };
    const { tree } = await chats.start({ people: [{ character: speaker }], actor: by });
    const send = async (/** @type {string | null} */ after, /** @type {string[]} */ ...texts) => (await chats.appendMessages({ tree, after, contents: texts.map(text => says(speaker, name, text)), actor: by })).node_ids;
    /** @returns {Promise<any[]>} each message right below it, as its text and then what is below that */
    const below = async (/** @type {string | null} */ parent) => {
        const ids = await chats.children(tree, parent === null ? null : (await chats.messageIds([parent]))[0]);
        const stored = await chats.stored(ids);
        const messages = await chats.decoded(ids.map(id => stored.get(id)));
        const nodes = await chats.externalIds(ids);
        return Promise.all(messages.map(async (m, i) => [m.mes, ...await below(nodes[i])]));
    };
    const remove = async (/** @type {string} */ node_id) => {
        const { item } = /** @type {any} */ (await chats.deleteSubtree({ tree, node_id, actor: by }));
        return { message: /** @type {bigint} */ ((await chats.messageIds([item.message]))[0]) };
    };
    return { speaker, tree, by, send, below, remove };
}

test('a restored line merges into the same one sent meanwhile', async () => {
    const { tree, by, send, below, remove } = await talk('Oda');
    const [top, a, b] = await send(null, 'top', 'a', 'b');
    const [c] = await send(a, 'c');
    const [inner] = await send(b, 'inner');
    for (const [node_id, name] of [[a, 'At a'], [c, 'At c']]) await chats.createBookmark({ tree, node_id, name, mode: MODE.pinned, actor: by });
    const earlier = await remove(inner);
    const line = await remove(a);
    const [a2, b2] = await send(top, 'a', 'b', 'after');
    await send(a2, 'd');

    assert.equal(await restoreFromBin(store, earlier), 'inside');
    assert.equal(await restoreFromBin(store, line), 'ok');
    assert.deepEqual(await below(top), [['a', ['b', ['after']], ['d'], ['c']]]);
    const { rows } = await chats.bookmarks({ tree, limit: 10 });
    assert.deepEqual(rows.map(row => [row.name, row.at]).sort(), [['At a', a2], ['At c', c]]);
    assert.equal(await restoreFromBin(store, line), 'gone');

    assert.equal(await restoreFromBin(store, earlier), 'ok');
    assert.deepEqual((await below(b2)).sort(), [['after'], ['inner']]);
    assert.deepEqual(await listBin(store, { limit: 10 }), []);
});

test('a restored line stays apart from others at its place', async () => {
    const { send, below, remove } = await talk('Pia');
    const [top, a] = await send(null, 'top', 'a', 'b');
    const line = await remove(a);
    await send(top, 'another');
    assert.equal(await restoreFromBin(store, line), 'ok');
    assert.deepEqual((await below(top)).sort(), [['a', ['b']], ['another']]);
    assert.deepEqual(await chats.messageIds([a]), [line.message]);
});

test('restored first messages merge', async () => {
    const { send, below, remove } = await talk('Quin');
    const older = await remove((await send(null, 'hello', 'one'))[0]);
    const newer = await remove((await send(null, 'hello', 'two'))[0]);
    assert.equal(await restoreFromBin(store, newer), 'ok');
    assert.equal(await restoreFromBin(store, older), 'ok');
    assert.deepEqual(await below(null), [['hello', ['two'], ['one']]]);
});

test('equal lines that went along with a character come back as one', async () => {
    const { speaker, send, below, remove } = await talk('Rae');
    const [top, a] = await send(null, 'top', 'a', 'b');
    const lines = [await remove(a)];
    lines.push(await remove((await send(top, 'a', 'c'))[0]));
    await lib.store.commit(lines.map(line => ({ kind: 'binRestored', ...line })));
    await lib.store.commit([{ kind: 'binned', entity: speaker, time: 1 }, ...lines.map(line => ({ kind: 'binned', ...line, withEntity: speaker, time: 1 }))]);
    assert.deepEqual(await below(top), []);
    assert.equal(await restoreFromBin(store, { entity: speaker }), 'ok');
    assert.deepEqual(await below(top), [['a', ['b'], ['c']]]);
});

test('a character comes back after the chat that lines of it were deleted from', async () => {
    const { speaker, tree, send, below, remove } = await talk('Sol');
    const [top, a] = await send(null, 'top', 'a');
    const line = await remove(a);
    await lib.store.commit([{ kind: 'binRestored', ...line }]);
    await lib.store.commit([{ kind: 'binned', entity: speaker, time: 1 }, { kind: 'binned', ...line, withEntity: speaker, time: 1 }]);
    await send(top, 'a');
    await lib.store.commit([{ kind: 'binned', entity: tree, time: 2 }]);
    assert.equal(await restoreFromBin(store, { entity: speaker }), 'inside');
    assert.deepEqual(await histories([speaker, tree]), [false, false]);
    assert.equal(await restoreFromBin(store, { entity: tree }), 'ok');
    assert.equal(await restoreFromBin(store, { entity: speaker }), 'ok');
    assert.deepEqual(await below(top), [['a']]);
});
