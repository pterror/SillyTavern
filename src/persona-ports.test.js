import assert from 'node:assert/strict';
import { afterAll, test } from 'bun:test';

import { emptyUser } from '../tests/converted-user.fixture.js';
import { PERSONA_DESCRIPTION_DEPTH, PERSONA_DESCRIPTION_POSITION } from '../packages/features/personas/settings.js';
import { descriptionPlaceOf, personaIn, personaOf } from './persona-records.js';
import { personaPorts } from './persona-ports.js';
import { deleteCharacters } from './bin.js';
import { singles } from './settings-cascade.js';
import { openSettingsDocument } from './settings-document.js';
import { writePlace } from './settings-places.js';

const user = await emptyUser('st-persona-ports-test-');
const other = await emptyUser('st-persona-ports-restored-');
afterAll(async () => {
    await user.close();
    await other.close();
});
const ports = personaPorts(/** @type {any} */ ({}));
const as = (/** @type {typeof user} */ { directories }, /** @type {string} */ handle) => /** @type {any} */ ({ handle, directories });
const position = PERSONA_DESCRIPTION_POSITION.name;
const depth = PERSONA_DESCRIPTION_DEPTH.name;
const card = (/** @type {string} */ name) => JSON.stringify({ spec: 'chara_card_v2', spec_version: '2.0', data: { name, description: `${name}, described`, extensions: {} } });

const { lib } = user.store;
const { id: ann } = await lib.writeCard({ avatar: 'Ann.png', lists: ['personas'] }, card('Ann'));
const { id: bob } = await lib.writeCard({ avatar: 'Bob.png' }, card('Bob'));
await openSettingsDocument(user.directories, 'u');

test('personas backed up are restored elsewhere once, with what they state', async () => {
    await writePlace(user.store, { level: 'character', id: `character:${ann}` }, { set: { [position]: 'chat', [depth]: 7 } }, { actor: null });
    const backup = await ports.backup(as(user, 'u'), String(ann));
    assert.deepEqual(backup.personas, { 'Ann.png': 'Ann' });
    assert.equal(backup.default_persona, 'Ann.png');

    const restored = await ports.restore(as(other, 'o'), JSON.parse(JSON.stringify(backup)));
    assert.equal(restored?.made.length, 1);
    assert.equal(restored?.played, restored?.made[0]);
    const there = other.store.lib;
    assert.deepEqual((await there.query({ within: { personas: true } })).rows.map((/** @type {any} */ row) => row.item.name), ['Ann']);
    assert.equal((await there.query({ within: { characters: true } })).total, 0);
    assert.deepEqual(await ports.backup(as(other, 'o'), restored?.played ?? null), backup);

    const again = await ports.restore(as(other, 'o'), backup);
    assert.deepEqual([again?.made, again?.skipped], [[], ['Ann']]);
    assert.equal(await ports.restore(as(other, 'o'), { name: 'no backup' }), null);
});

test('what is known of a persona, and where its description goes', async () => {
    assert.deepEqual(await personaOf(lib, ann), { id: ann, name: 'Ann', avatar: 'Ann.png', description: 'Ann, described' });
    assert.equal(await personaOf(lib, 99999n), null);
    const spoken = { places: [{ level: 'tab', statements: singles({ persona: String(ann) }) }, { level: 'character', id: `character:${bob}`, statements: singles({ [position]: 'none' }) }] };
    assert.equal((await personaIn(user.directories, spoken))?.id, ann);
    const place = await descriptionPlaceOf(user.directories, spoken, ann);
    assert.deepEqual([place.position, place.depth], ['chat', 7]);
    await deleteCharacters(user.store, user.directories, [ann], { actor: { user: 'u' } });
    assert.equal(await personaOf(lib, ann), null);
    assert.equal(await personaIn(user.directories, spoken), null);
});
