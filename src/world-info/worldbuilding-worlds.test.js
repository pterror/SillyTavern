import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { afterAll, test } from 'bun:test';

import { TYPE } from '../library-codes.js';
import { CHOICE, readChoices, takeUpstreamLastOpened } from '../settings-model/book-choices.js';
import { EMBEDDED_NAME_ERROR, LENGTH_ERROR, NAME_ERROR, worldbuildingWorldPorts } from './worldbuilding-worlds.js';
import { withPictureUrls } from './worldbuilding-pictures.js';

const { emptyUser } = await import('../../tests/converted-user.fixture.js');
const user = await emptyUser('st-worldbuilding-worlds-test-');
afterAll(() => user.close());
const lib = user.store.lib;
const uiUser = /** @type {import('@st/server-ui').User} */ ({ handle: 'u', directories: user.directories });
const who = { user: uiUser, session: 's' };

/** @type {import('../settings-documents.js').BookChooser[][]} */
const changes = [];
const ports = worldbuildingWorldPorts({
    libOf: async () => lib,
    countTokens: async (_user, texts) => ({ counts: texts.map(text => text.length), key: 'test' }),
    async booksChanged(_user, change) {
        const done = await change();
        changes.push(done.choosers);
        return done;
    },
});

const owner = lib.nextId++;
await lib.store.commit([{ kind: 'entityCreate', entity: owner, type: TYPE.user, key: 'u', added: 0 }]);

/**
 * @param {import('@st/worldbuilding/server').NewWorld | 'missing'} made
 */
function bookOf(made) {
    if (typeof made === 'string' || 'rejected' in made) throw new Error(`nothing made: ${JSON.stringify(made)}`);
    return made.book;
}

/**
 * @param {string} name
 * @param {unknown} contents
 */
function upload(name, contents) {
    const file = path.join(user.dataRoot, `upload-${name}`);
    fs.writeFileSync(file, JSON.stringify(contents));
    return { path: file, name, type: 'application/json', size: 0 };
}

const names = async () => (await ports.readWorlds(uiUser)).map(w => w.name);

test('creates a world by name unless taken or invalid', async () => {
    const lantern = bookOf(await ports.createWorld(who, 'Lantern'));
    assert.deepEqual(await ports.readWorld(uiUser, lantern), { id: lantern, name: 'Lantern', entries: 0, isGlobal: false, nameSuggestion: null, picture: null, description: '', descriptionTokens: 0, descriptionTokensKey: null, cameWith: null });
    assert.deepEqual(await ports.createWorld(who, 'Lantern'), { rejected: 'A world named "Lantern" already exists.' });
    assert.deepEqual(await ports.createWorld(who, '__embedded__'), { rejected: EMBEDDED_NAME_ERROR });
    assert.deepEqual(await ports.createWorld(who, 'a/b'), { rejected: NAME_ERROR });
    assert.deepEqual(await ports.createWorld(who, 'con'), { rejected: NAME_ERROR });
    assert.deepEqual(await ports.createWorld(who, 'é'.repeat(126)), { rejected: LENGTH_ERROR });
    assert.equal(await ports.readWorld(uiUser, '999999'), null);
});

test('imports a file under a free name', async () => {
    const book = { entries: { 0: { uid: 0, key: ['Ilse'], comment: ' Ilse', content: 'Keeper.' }, 1: { uid: 1, key: ['lamp'], content: 'A lamp.' } } };
    const ashfall = bookOf(await ports.importWorld(who, upload('Ashfall.json', book)));
    const world = await ports.readWorld(uiUser, ashfall);
    assert.deepEqual({ ...world, nameSuggestion: null }, { id: ashfall, name: 'Ashfall', entries: 2, isGlobal: false, nameSuggestion: null, picture: null, description: '', descriptionTokens: 0, descriptionTokensKey: null, cameWith: null });
    assert.deepEqual({ ...world?.nameSuggestion, example: world?.nameSuggestion?.example?.text }, { entries: 1, example: ' Ilse', running: null, marked: 0 }, 'an imported key with the title\'s words is offered as a name');
    assert.equal(await ports.markTitleKeysAsNames(who, ashfall), 'ok');
    assert.deepEqual((await ports.readWorld(uiUser, ashfall))?.nameSuggestion, null, 'a book of one chunk is marked in the action\'s own request');
    const thing = String(world?.nameSuggestion?.example?.thing);
    assert.deepEqual(await lib.store.worldQuery('worldbuildingLabels', { book: BigInt(ashfall), entities: [BigInt(thing)] }), [{ thing, text: ' Ilse', labelKind: 'name' }]);
    const again = bookOf(await ports.importWorld(who, upload('Ashfall.json', { kind: 'memory', entries: [{ name: 'Inn', entry: 'An inn.', keywords: ['inn'], weight: 1, enabled: true }] })));
    assert.deepEqual(await ports.readWorld(uiUser, again), { id: again, name: 'Ashfall (1)', entries: 1, isGlobal: false, nameSuggestion: null, picture: null, description: '', descriptionTokens: 0, descriptionTokensKey: null, cameWith: null });
    assert.deepEqual(await ports.importWorld(who, upload('notes.json', { notes: [] })), { rejected: 'This file isn\'t a world: it holds no entries SillyTavern, NovelAI, Agnai or Risu can make.' });
    assert.deepEqual(await names(), ['Ashfall (1)', 'Ashfall', 'Lantern']);
});

test('copies a world to the next free name', async () => {
    const [ashfall] = (await ports.readWorlds(uiUser)).filter(w => w.name === 'Ashfall');
    const copy = bookOf(await ports.duplicateWorld(who, ashfall.id));
    assert.deepEqual(await ports.readWorld(uiUser, copy), { id: copy, name: 'Ashfall (2)', entries: 2, isGlobal: false, nameSuggestion: null, picture: null, description: '', descriptionTokens: 0, descriptionTokensKey: null, cameWith: null });
    const exported = await ports.exportWorld(uiUser, copy);
    assert.equal(exported?.fileName, 'Ashfall (2).json');
    assert.deepEqual(Object.values(JSON.parse(exported?.json ?? '{}').entries).map((/** @type {any} */ e) => e.key), [['Ilse'], ['lamp']]);
    assert.equal(await ports.duplicateWorld(who, '999999'), 'missing');
    assert.equal(await ports.exportWorld(uiUser, '999999'), null);
});

test('opens the requested, last opened or first world', async () => {
    const [first, , , lantern] = await ports.readWorlds(uiUser);
    assert.equal(lantern.name, 'Lantern');
    assert.equal(await ports.openWorld(who, null), first.id);
    assert.equal(await ports.openWorld(who, lantern.id), lantern.id);
    assert.equal(await ports.openWorld(who, null), lantern.id);
    assert.equal(await ports.openWorld(who, '999999'), null);
    assert.equal(await ports.openWorld(who, null), lantern.id);

    assert.equal(await ports.renameWorld(who, lantern.id, 'Lantern House'), 'ok');
    assert.equal((await ports.readWorld(uiUser, lantern.id))?.name, 'Lantern House');
    assert.equal(await ports.openWorld(who, null), lantern.id);
    assert.deepEqual(await ports.renameWorld(who, lantern.id, 'Ashfall'), { rejected: 'A world named "Ashfall" already exists.' });
    assert.deepEqual(await ports.renameWorld(who, lantern.id, 'a:b'), { rejected: NAME_ERROR });
    assert.equal(await ports.renameWorld(who, '999999', 'x'), 'missing');

    const kiln = bookOf(await ports.createWorld(who, 'Kiln'));
    const listed = await ports.readWorlds(uiUser);
    assert.deepEqual(listed.slice(-2).map(w => w.id), [kiln, lantern.id]);
    assert.deepEqual(await ports.deleteWorld(who, kiln), { next: lantern.id }, 'the next world is the one the list orders after');
    assert.deepEqual(await ports.deleteWorld(who, lantern.id), { next: listed[listed.length - 3].id }, 'the last world\'s next is the one before it');
    assert.equal(await ports.readWorld(uiUser, lantern.id), null);
    assert.equal(await ports.openWorld(who, null), first.id);
    assert.equal(await ports.deleteWorld(who, lantern.id), 'missing');
});

test('stores the global selection by id', async () => {
    const [one, two, three] = await ports.readWorlds(uiUser);
    changes.length = 0;
    assert.equal(await ports.setGlobal(who, [{ book: one.id, isGlobal: true }]), 'ok');
    assert.equal(await ports.setGlobal(who, [{ book: two.id, isGlobal: true }]), 'ok');
    assert.equal(await ports.setGlobal(who, [{ book: two.id, isGlobal: true }]), 'ok');
    assert.deepEqual((await ports.readWorlds(uiUser)).map(w => w.isGlobal), [true, true, false]);
    assert.deepEqual(changes.map(c => c.length), [1, 1, 0]);
    assert.deepEqual(changes[0], [{ owner, slot: CHOICE.selected, type: TYPE.user, key: 'u' }]);
    assert.equal(await ports.setGlobal(who, [{ book: one.id, isGlobal: false }]), 'ok');
    assert.deepEqual((await readChoices(lib, [owner])).get(owner)?.get(CHOICE.selected), [two.name]);
    changes.length = 0;
    assert.equal(await ports.setGlobal(who, [{ book: two.id, isGlobal: false }, { book: three.id, isGlobal: true }]), 'ok');
    assert.deepEqual((await readChoices(lib, [owner])).get(owner)?.get(CHOICE.selected), [three.name]);
    assert.deepEqual(changes.map(c => c.length), [1], 'a batch is one write');
    assert.equal(await ports.setGlobal(who, [{ book: two.id, isGlobal: true }, { book: '999999', isGlobal: true }]), 'missing');
    assert.deepEqual((await readChoices(lib, [owner])).get(owner)?.get(CHOICE.selected), [three.name], 'a batch naming a missing world writes nothing');
    assert.equal(await ports.setGlobal(who, [{ book: three.id, isGlobal: false }, { book: two.id, isGlobal: true }]), 'ok');
    changes.length = 0;
    assert.deepEqual(await ports.deleteWorld(who, two.id), { next: three.id });
    assert.ok(changes[0].some(c => c.owner === owner && c.slot === CHOICE.selected), 'the delete names the user as a chooser');
    assert.deepEqual((await readChoices(lib, [owner])).get(owner)?.get(CHOICE.selected) ?? [], []);
    assert.equal(await ports.setGlobal(who, [{ book: two.id, isGlobal: true }]), 'missing');
});

test('opens the upstream last edited world', async () => {
    const [world] = await ports.readWorlds(uiUser);
    await takeUpstreamLastOpened(lib, 'u', { power_user: { wi_last_editor_book: world.name } });
    assert.deepEqual((await readChoices(lib, [owner])).get(owner)?.get(CHOICE.lastOpened), [world.name]);
    await takeUpstreamLastOpened(lib, 'u', { power_user: { wi_last_editor_book: 'No such world' } });
    assert.deepEqual((await readChoices(lib, [owner])).get(owner)?.get(CHOICE.lastOpened) ?? [], []);
    await takeUpstreamLastOpened(lib, 'nobody', { power_user: { wi_last_editor_book: world.name } });
});

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);

/**
 * @param {string} name
 * @param {Buffer} bytes
 */
function image(name, bytes) {
    const file = path.join(user.dataRoot, `upload-${name}`);
    fs.writeFileSync(file, bytes);
    return { path: file, name, type: 'image/png', size: bytes.length };
}

test('stores world and entry pictures outside the world file', async () => {
    const book = bookOf(await ports.createWorld(who, 'Drowned Coast'));
    await lib.books.write('Drowned Coast', { entries: { 0: { uid: 0, key: ['Ilse'], content: 'Ilse keeps the inn.' } }, description: 'A delta.' });
    assert.equal((await ports.readWorld(uiUser, book))?.description, 'A delta.', 'a world file\'s description is the world\'s');
    assert.equal((await ports.readWorld(uiUser, book))?.descriptionTokens, 'A delta.'.length, 'the world opens with its description\'s count');
    assert.equal(await ports.setWorldDescription(who, book, 'A drowned delta.'), 'ok');
    assert.equal((await ports.readWorld(uiUser, book))?.description, 'A drowned delta.');

    assert.deepEqual(await ports.setPicture(who, book, null, image('notes.txt', Buffer.from('words'))), { rejected: 'That file is no image: send a PNG, JPEG, WebP or GIF.' });
    assert.equal(await ports.setPicture(who, book, null, image('coast.png', PNG)), 'ok');
    const id = `${crypto.createHash('sha256').update(PNG).digest('hex')}.png`;
    assert.equal((await ports.readWorld(uiUser, book))?.picture, `/stored-images/${id}`);
    assert.equal((await ports.readWorlds(uiUser)).find(w => w.id === book)?.picture, `/stored-images/${id}`);
    assert.ok(fs.existsSync(path.join(user.directories.root, 'stored-images', id)));

    const [{ entity: ilse }] = await lib.books.storedEntries(BigInt(book));
    assert.equal(await ports.setPicture(who, book, String(ilse.id), image('ilse.png', PNG)), 'ok');
    const overview = withPictureUrls(await lib.store.worldQuery('worldbuildingOverview', { book: BigInt(book), groupBy: null, firstRank: 0, endRank: 5, stepLandedOn: null, cardTextCharacters: 50, regionColumns: [], regionRows: [] }));
    assert.equal(overview.entries[0].picture, `/stored-images/${id}`);
    assert.equal((await lib.store.worldQuery('worldbuildingEntry', { book: BigInt(book), entry: ilse.id })).picture, id);

    const copy = bookOf(await ports.duplicateWorld(who, book));
    assert.equal((await ports.readWorld(uiUser, copy))?.picture, `/stored-images/${id}`);
    const exported = JSON.parse(/** @type {any} */ (await ports.exportWorld(uiUser, book)).json);
    assert.equal(exported.description, 'A drowned delta.');
    assert.ok(!('picture' in (exported.entries[0].extensions ?? {})), 'the export leaves the entry\'s picture out');
    assert.ok(!Object.keys(exported).some(k => k.includes('picture')), 'and the world\'s');
    const imported = bookOf(await ports.importWorld(who, upload('Again.json', { entries: { 0: { uid: 0, key: ['x'], content: 'x', extensions: { picture: id } } } })));
    const [{ entity: kept }] = await lib.books.storedEntries(BigInt(imported));
    assert.equal((await lib.store.worldQuery('worldbuildingEntry', { book: BigInt(imported), entry: kept.id })).picture, null, 'an imported file names no picture');

    assert.equal(await ports.setPicture(who, book, String(ilse.id), null), 'ok');
    assert.equal((await lib.store.worldQuery('worldbuildingEntry', { book: BigInt(book), entry: ilse.id })).picture, null);
    assert.equal(await ports.setPicture(who, book, null, null), 'ok');
    assert.equal((await ports.readWorld(uiUser, book))?.picture, null);
    assert.equal(await ports.setPicture(who, book, '999999', null), 'no entry');
    assert.equal(await ports.setPicture(who, '999999', null, null), 'missing');
    assert.equal(await ports.setWorldDescription(who, '999999', 'x'), 'missing');
});
