import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { afterAll, test } from 'bun:test';

import { emptyUser, writeLibraryCard } from '../tests/converted-user.fixture.js';
import { normalizeGroupRecord } from './group-id.js';
import { statementsHeld } from './held.js';
import { writeUserImage } from './image-entities.js';
import { TYPE } from './library-codes.js';
import { presentIds } from './present.js';
import { singlesOf } from './settings-cascade.js';
import { importGroup } from './upstream-groups.js';

const user = await emptyUser('st-upstream-groups-test-');
afterAll(() => user.close());
const { store, directories } = user;
const { lib } = store;
const PNG = fs.readFileSync(path.join(import.meta.dirname, '../public/img/ai4.png'));
const options = { dateAdded: 1700000000000, actor: { user: 'u', session: null } };
const make = (/** @type {string} */ name) => writeLibraryCard(user, `${name}.png`, JSON.stringify({ spec: 'chara_card_v2', spec_version: '2.0', data: { name, description: '', extensions: {} } }), PNG);
const start = (/** @type {bigint} */ tree) => ({ tree, at: null });
const statedAt = async (/** @type {bigint} */ tree) => singlesOf({ statements: await statementsHeld(lib.store, start(tree)) });

test('a group becomes a history with its members present and its settings stated from the start', async () => {
    const [ann, bea] = [await make('Ann'), await make('Bea')];
    fs.mkdirSync(path.join(directories.userImages, 'groups'), { recursive: true });
    fs.writeFileSync(path.join(directories.userImages, 'groups/a party.png'), PNG);
    await writeUserImage(lib, 'user/images/groups/a party.png', PNG);
    const group = normalizeGroupRecord({
        id: 1700000000000, name: 'Party', members: ['Bea.png', 'Gone.png', 'Ann.png'], disabled_members: ['Ann.png'], fav: 'true', avatar_url: '/user/images/groups/a%20party.png',
        activation_strategy: 3, generation_mode: 2, allow_self_responses: true, generation_mode_join_prefix: '<', generation_mode_join_suffix: '', auto_mode_delay: 7,
    });
    const { history, made, warnings } = await importGroup(store, directories, group, options);
    assert.equal(made, true);
    assert.deepEqual(warnings, ['no character with the avatar Gone.png, a member']);
    assert.deepEqual((await presentIds(lib.store, start(history))).map(({ id, muted }) => [id, muted]), [[bea, false], [ann, true]]);
    assert.deepEqual(await statedAt(history), {
        'replies/choosing': 'pooled', 'replies/allow_self': true, 'replies/definitions': 'everyone', 'replies/definitions_prefix': '<', 'replies/definitions_suffix': '', 'replies/automatic_delay': 7,
    });
    const [row] = await lib.historyRows(await lib.entities([history]));
    assert.deepEqual([row.name, row.fav, row.date_added, row.picture], ['Party', true, options.dateAdded, 'user/images/groups/a party.png']);

    assert.deepEqual(await importGroup(store, directories, { ...group, name: 'Other' }, options), { history, made: false, warnings: [] });
    assert.deepEqual(await lib.ids(TYPE.history, ['1700000000000']), [history]);
});

test('what a group\'s file leaves out is not stated', async () => {
    const { history, warnings } = await importGroup(store, directories, { id: '5', members: null, avatar_url: 'img/five.png', activation_strategy: 9 }, options);
    assert.deepEqual(await statedAt(history), {});
    assert.deepEqual(await presentIds(lib.store, start(history)), []);
    assert.deepEqual(warnings, ['its picture "img/five.png" isn\'t among the user\'s images']);
});
