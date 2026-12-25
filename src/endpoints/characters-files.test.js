import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { afterAll, test } from 'bun:test';
import express from 'express';

import { emptyUser, writeLibraryCard } from '../../tests/converted-user.fixture.js';
import { deleteCharacters, emptyBin, listBin } from '../bin.js';
import { newSessionKey } from '../chat-engine.js';
import { write } from '../character-card-parser.js';
import { TYPE } from '../library-codes.js';

const user = await emptyUser('st-character-files-test-');
const { store, directories } = user;
const { lib } = store;
const { router, watchDroppedCharacters } = await import('./characters.js');

const app = express();
app.use(express.json());
app.use((/** @type {any} */ request, _response, next) => {
    request.user = user.user;
    next();
});
app.use('/api/characters', router);
const server = app.listen(0, '127.0.0.1');
await new Promise(resolve => server.once('listening', resolve));
afterAll(async () => {
    await new Promise(resolve => server.close(resolve));
    await user.close();
});

const session = newSessionKey();
const post = (/** @type {string} */ route, /** @type {object} */ body) => fetch(`http://127.0.0.1:${/** @type {any} */ (server.address()).port}/api/characters/${route}`, {
    method: 'POST', headers: { 'content-type': 'application/json', 'X-ST-Session': session }, body: JSON.stringify(body),
});
const image = fs.readFileSync(path.join(import.meta.dirname, '../../public/img/ai4.png'));
const cardOf = (/** @type {string} */ name) => JSON.stringify({ spec: 'chara_card_v2', spec_version: '2.0', name, data: { name, description: '', first_mes: 'Hi.', extensions: {} } });
const make = (/** @type {string} */ name) => writeLibraryCard(user, `${name}.png`, cardOf(name), write(image, cardOf(name)));
const idOf = async (/** @type {string} */ avatar) => (await lib.ids(TYPE.character, [avatar]))[0];
const scan = async () => {
    const watch = watchDroppedCharacters(directories);
    await watch.first;
    await watch.close();
};

test('a deleted character is in the bin, and its picture is not taken for a new card', async () => {
    const ann = await make('Ann');
    await deleteCharacters(store, directories, [ann], { actor: { user: 'u', session: null } });
    assert.deepEqual((await listBin(store, { limit: 5 })).map(item => item.thing), [{ entity: String(ann) }]);
    fs.writeFileSync(path.join(directories.characters, 'Dropped.png'), write(image, cardOf('Dropped')));
    await scan();
    assert.equal(await idOf('Ann.png'), null);
    assert.notEqual(await idOf('Dropped.png'), null);

    fs.writeFileSync(path.join(directories.characters, 'Ann.png'), write(image, cardOf('Another Ann')));
    await scan();
    assert.notEqual(await idOf('Ann.png'), null);
    assert.notEqual(await idOf('Ann.png'), ann);
    await emptyBin(store, directories);
    assert.equal(fs.existsSync(path.join(directories.characters, 'Ann.png')), true);
});

test('a favorite is switched for the character named', async () => {
    const bea = await make('Bea');
    assert.deepEqual(await (await post('fav', { id: String(bea), toggle: true })).json(), { fav: true });
    assert.equal((await lib.character(bea))?.fav, true);
    assert.equal((await post('fav', { id: '99999', fav: true })).status, 404);
});
