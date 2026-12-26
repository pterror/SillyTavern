import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { afterAll, test } from 'bun:test';

import { emptyUser, writeLibraryCard } from '../../tests/converted-user.fixture.js';
import { deleteCharacters, emptyBin, listBin } from '../bin.js';
import { write } from '../character-card-parser.js';
import { TYPE } from '../library-codes.js';

const user = await emptyUser('st-character-files-test-');
const { store, directories } = user;
const { lib } = store;
const { watchDroppedCharacters } = await import('./characters.js');

afterAll(() => user.close());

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
