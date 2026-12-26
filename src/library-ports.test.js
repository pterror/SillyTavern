import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { afterAll, test } from 'bun:test';

import { binFeature } from '@st/bin/server';
import { charactersFeature } from '@st/characters/server';
import { emptyUser, writeLibraryCard } from '../tests/converted-user.fixture.js';
import { listsOf } from './library-engine.js';
import { binPorts, characterPorts } from './library-ports.js';

const user = await emptyUser('st-library-ports-test-');
afterAll(() => user.close());
const { lib } = user.store;
const PNG = fs.readFileSync(path.join(import.meta.dirname, '../public/img/ai4.png'));
const characters = charactersFeature(characterPorts({ historiesDeleted: async () => {} }));
const bin = binFeature(binPorts);
const context = /** @type {any} */ ({ user: { handle: 'u', directories: user.directories }, session: 's', actsFor: 's', device: null, chat: null, upload: null });
const make = (/** @type {string} */ name) => writeLibraryCard(user, `${name}.png`, JSON.stringify({ spec: 'chara_card_v2', spec_version: '2.0', data: { name, description: '', extensions: {} } }), PNG);
const inBin = async () => /** @type {import('@st/bin/protocol').Item[]} */ (await bin.queries['bin.list'].run(context, { after: null, limit: 10 }));

test('characters go to the bin and come back, all of those named or none', async () => {
    const [ann, bea] = [String(await make('Ann')), String(await make('Bea'))];
    const refused = await characters.actions['characters.delete'](context, { characters: [ann, '99999'], keepPictures: true });
    assert.equal(typeof /** @type {any} */ (refused).rejected, 'string');
    assert.deepEqual(await inBin(), []);
    assert.deepEqual(
        await characters.actions['characters.delete'](context, { characters: [ann, bea], keepPictures: true }),
        { changed: [], outcome: { done: true, linked: null, name: null } },
    );
    assert.deepEqual((await inBin()).map((item) => item.name).sort(), ['Ann', 'Bea']);
    assert.deepEqual(await bin.actions['bin.restore'](context, { thing: { entity: ann } }), { changed: [] });
    assert.equal(typeof /** @type {any} */ (await bin.actions['bin.restore'](context, { thing: { entity: ann } })).rejected, 'string');
    assert.deepEqual(await bin.queries['bin.contents'].run(context, { thing: { entity: bea }, after: null, limit: 10 }), []);
    const erased = () => /** @type {any} */ (bin.views['bin.erased'])(context);
    const before = await erased();
    await bin.actions['bin.emptyAll'](context, {});
    assert.notEqual(await erased(), before);
    assert.equal(await erased(), await erased());
    assert.deepEqual(await inBin(), []);
    assert.deepEqual([await lib.character(BigInt(ann)) !== null, await lib.character(BigInt(bea))], [true, null]);
});

test('a character is put in the lists named', async () => {
    const cy = await make('Cy');
    await characters.actions['characters.listed'](context, { character: String(cy), lists: ['characters', 'personas'] });
    assert.deepEqual(listsOf(/** @type {any} */ (await lib.character(cy))), ['characters', 'personas']);
    assert.equal(typeof /** @type {any} */ (await characters.actions['characters.listed'](context, { character: '99999', lists: ['personas'] })).rejected, 'string');
});
