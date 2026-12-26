import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

import { afterAll, beforeAll, expect, test } from 'bun:test';

import { loadEngine } from '../engine/load.js';
import { TYPE } from '../src/library-codes.js';
import { LibraryEngine } from '../src/library-engine.js';
import { draft } from '../src/settings-model/entity-draft.js';
import { writeDrafts } from '../src/settings-model/model-store.js';
import { PLACE_FIELD as FIELD } from '../src/settings-places.js';
import { STORE_DIR, closeUserStores, userStore } from '../src/user-stores.js';
import { emptyUser } from './converted-user.fixture.js';

const ROOT = path.join(import.meta.dirname, '..');
const KEPT = [
    { set: { key: 'name', equals: 'play_message_sound' }, aspect: 'value', value: true },
    { set: true, aspect: 'on:preset:a', value: true },
    { set: { key: 'name', equals: 'theme/main_text_color' }, aspect: 'value', value: 'Zoë’s “red”' },
];
const NOTHING_READS = ['active_character', 'active_group'].map(name => ({ set: { key: 'name', equals: name }, aspect: 'value', value: `${name}.png` }));

/** @type {Awaited<ReturnType<typeof emptyUser>>} */
let user;

const run = (/** @type {string} */ dataRoot) => {
    const { stdout, stderr, status: exitCode } = spawnSync(process.execPath, [path.join(ROOT, 'scripts/delete-active-character.mjs'), '--data-root', dataRoot], { cwd: ROOT });
    return { said: stdout.toString().trim(), failed: stderr.toString().trim(), exitCode };
};

let copies = 0;
/** A copy that this process hasn't had open: a store counts as held by whoever opened it once. */
function copyOf(/** @type {string} */ dataRoot) {
    const copy = `${user.dataRoot}-${++copies}`;
    fs.cpSync(dataRoot, copy, { recursive: true });
    return copy;
}

/** Each place's values. */
async function stored(/** @type {string} */ dataRoot) {
    const lib = await LibraryEngine.open(loadEngine().binding, path.join(copyOf(dataRoot), 'u', STORE_DIR));
    const read = async (/** @type {number} */ type, /** @type {string} */ key) => {
        const entity = await lib.entity(type, key);
        return entity && Object.fromEntries(entity.values.map(value => [value.field, value.json === undefined ? value.text : JSON.parse(value.json)]));
    };
    const all = { user: await read(TYPE.user, 'u'), phone: await read(TYPE.device, 'phone'), other: await read(TYPE.device, 'other'), tab: await read(TYPE.tabView, 'tab') };
    await lib.close();
    return all;
}

beforeAll(async () => {
    user = await emptyUser('st-delete-active-');
    await writeDrafts(user.store.lib, [
        draft(TYPE.user, 'u', { [FIELD]: [KEPT[0], NOTHING_READS[0], KEPT[1], NOTHING_READS[1], KEPT[2]], 's:username': 'Uma' }),
        draft(TYPE.device, 'phone', { [FIELD]: [NOTHING_READS[0]], 'device:name': 'Phone' }),
        draft(TYPE.device, 'other', { [FIELD]: KEPT, 'device:name': 'Other' }),
        draft(TYPE.tabView, 'tab', { [FIELD]: [...KEPT, NOTHING_READS[1]] }),
    ], {});
    await closeUserStores();
});
afterAll(async () => {
    await user.close();
    for (let i = 1; i <= copies; i++) fs.rmSync(`${user.dataRoot}-${i}`, { recursive: true, force: true });
});

test('deletes the two settings wherever they are stored and nothing else; again it finds nothing', async () => {
    const dataRoot = copyOf(user.dataRoot);
    const before = await stored(dataRoot);
    expect(before.user?.[FIELD]).toHaveLength(5);
    expect(run(dataRoot)).toEqual({ said: 'deleted active_character (2 stored); deleted active_group (2 stored)', failed: '', exitCode: 0 });
    const after = await stored(dataRoot);
    const phone = { ...before.phone };
    delete phone[FIELD];
    expect(after).toEqual({ user: { ...before.user, [FIELD]: KEPT }, phone, other: before.other, tab: { ...before.tab, [FIELD]: KEPT } });
    expect(run(dataRoot)).toEqual({ said: 'nothing to delete', failed: '', exitCode: 0 });
    expect(await stored(dataRoot)).toEqual(after);
});

test('does nothing while a server has the data open', async () => {
    await userStore(user.directories, 'u');
    const { said, failed, exitCode } = run(user.dataRoot);
    expect([said, exitCode]).toEqual(['', 1]);
    expect(failed).toContain('stop the server first');
});
