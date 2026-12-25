import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { afterAll, test } from 'bun:test';

import { emptyUser } from '../tests/converted-user.fixture.js';
import { serverDirectory } from './server-directory.js';
import { LISTS, TYPE } from './library-codes.js';
import { listsOf } from './library-engine.js';
import { readPlaces } from './settings-places.js';
import { singles } from './settings-cascade.js';
import { connectImported, connectPersonas, importPersonas, personaRecordsOf } from './persona-import.js';
import { personasFromUpstream } from './settings-model/personas.js';

const user = await emptyUser('st-persona-import-test-');
afterAll(() => user.close());
const { store, directories } = user;
const { lib } = store;
const card = (/** @type {string} */ name) => JSON.stringify({ spec: 'chara_card_v2', spec_version: '2.0', data: { name, description: '', extensions: {} } });
await lib.writeCard({ avatar: 'Bob.png' }, card('Bob'));
const history = lib.nextId++;
await lib.store.commit([{ kind: 'entityCreate', entity: history, type: TYPE.history, key: '17', added: 1 }]);

test('personas become characters and are exported again', async () => {
    await lib.writeCard({ avatar: 'Taken.png' }, card('Taken'));
    fs.copyFileSync(path.join(serverDirectory, 'public/img/ai4.png'), path.join(directories.avatars, 'a.png'));
    fs.writeFileSync(path.join(directories.avatars, 'bad.png'), 'x');
    const p = (r) => ({ description: 'd', position: 0, depth: 2, role: 0, lorebook: '', title: '', ...r });
    const from = personasFromUpstream({ persona_data: { 'a.png': p({ name: 'Ann', position: 4, title: 'T', connections: [{ type: 'character', id: 'Bob.png' }, { type: 'group', id: '17' }, { type: 'character', id: 'Late.png' }] }), 'Taken.png': p({ name: 'Tak' }), 'bad.png': p({ name: 'Bad', lorebook: 'None' }) }, user_avatar: 'a.png' });
    const done = await importPersonas(store, directories, from.personas);
    assert.deepEqual(done.made, ['a.png', 'Taken.png', 'bad.png']);
    assert.equal(done.warnings.length, 2, done.warnings.join('\n'));
    const ann = done.ids.get('a.png');
    assert.deepEqual(listsOf(await lib.character(ann)), [LISTS.personas]);
    assert.ok(fs.existsSync(path.join(directories.characters, 'a.png')));
    const records = await personaRecordsOf(lib, [...done.ids.values()]);
    assert.deepEqual(records.map(r => r.record), [from.personas[0].record, from.personas[1].record, { ...from.personas[2].record, lorebook: '' }]);
    assert.notEqual(records[1].avatar, 'Taken.png');
    assert.deepEqual((await importPersonas(store, directories, [from.personas[0]])).made, []);
    assert.deepEqual(await connectPersonas(store, from.connected, done.ids, { later: true }), []);
    const [start] = await readPlaces(store, { point: { tree: history, at: null } });
    assert.deepEqual(start.statements, singles({ persona: String(ann) }));
    const late = (await lib.writeCard({ avatar: 'Late.png' }, card('Late'))).id;
    assert.deepEqual(await connectImported(store), []);
    const [place] = await readPlaces(store, { character: late });
    assert.deepEqual(place.statements, singles({ persona: String(ann) }));
});
