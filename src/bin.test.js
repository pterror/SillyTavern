import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { afterAll, test } from 'bun:test';

import { emptyUser, writeLibraryCard } from '../tests/converted-user.fixture.js';
import { deleteCharacters, deletedPictures, emptyBin, emptyFromBin, insideBin, isDeletedPicture, listBin, restoreFromBin } from './bin.js';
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

test('a lorebook comes back under another name when its own was taken', async () => {
    await lib.books.write('Lore', { entries: {} });
    const [book] = await lib.ids(TYPE.book, ['Lore']);
    await lib.store.commit([{ kind: 'binned', entity: /** @type {bigint} */ (book), time: 1 }]);
    await lib.books.write('Lore', { entries: {} });
    const [item] = await listBin(store, { limit: 1 });
    assert.deepEqual([item.kind, item.name], ['lorebook', 'Lore']);
    assert.equal(await restoreFromBin(store, { entity: /** @type {bigint} */ (book) }), 'ok');
    assert.deepEqual(await lib.ids(TYPE.book, ['Lore (2)']), [book]);
});
