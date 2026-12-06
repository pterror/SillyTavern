import assert from 'node:assert/strict';
import { afterAll, test } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { write as writeCardIntoPng } from './character-card-parser.js';
import { testTmpdir } from '../tests/util/temp-run-root.js';
import { TYPE } from './library-codes.js';
import { readPlaces, writePlace } from './settings-places.js';
import { startSource, startTab } from './tab-start.js';
import { useTab } from './tab-use.js';

const stores = await import('./user-stores.js');
const { loadEngine } = await import('../engine/load.js');
const engineBinding = loadEngine().binding;
stores.setStoreEngine(() => engineBinding);
afterAll(() => stores.closeUserStores());

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const user = 'u';
const card = JSON.stringify({ spec: 'chara_card_v2', spec_version: '2.0', name: 'Aria', data: { name: 'Aria', first_mes: '', alternate_greetings: [], extensions: {} } });
const avatar = 'aria.png';

async function newStore() {
    const root = fs.mkdtempSync(path.join(testTmpdir(), 'st-tab-start-test-'));
    const directories = { characters: path.join(root, 'characters'), chats: path.join(root, 'chats'), root, files: path.join(root, 'user', 'files') };
    for (const dir of [directories.characters, directories.chats, directories.files]) fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(directories.characters, avatar), writeCardIntoPng(fs.readFileSync(path.join(__dirname, '..', 'public', 'img', 'ai4.png')), card));
    const store = await stores.userStore(directories);
    await store.lib.writeCard(directories, avatar, card);
    return store;
}

/**
 * @param {any} store
 * @param {string} session
 * @param {Record<string, unknown>} set
 */
const state = (store, session, set) => writePlace(store, { level: 'tab', id: session }, { set }, { actor: { user, session } });

/**
 * @param {any} store
 * @param {string} session
 */
async function tabOverrides(store, session) {
    const places = await readPlaces(store, { statements: {} }, { session });
    return places.find(p => p.level === 'tab')?.overrides ?? {};
}

const A = '0190a1b2-0000-7000-8000-00000000000a';
const B = '0190a1b2-0000-7000-8000-00000000000b';
const PINNED = { 'view/panel/left/pinned': true, 'view/Characters_PerPage': '50', 'view/characterSearchFormVisible': 'true' };

test('a tab that has a session keeps it and what its tab states', async () => {
    const store = await newStore();
    assert.deepEqual(await startTab(store, { user, session: A }), { session: A, position: null });
    await state(store, A, PINNED);
    assert.deepEqual((await startTab(store, { user, session: A })).session, A);
    assert.deepEqual(await tabOverrides(store, A), PINNED);
});

test('a new tab starts as a copy of the tab used last, then goes its own way', async () => {
    const store = await newStore();
    const [tree] = await store.people.trees([{ avatar }]);
    const treeSpeaker = (await store.people.byAvatar([avatar])).get(avatar) ?? null;
    await startTab(store, { user, session: A });
    const done = await store.chats.appendMessages({ tree, treeSpeaker, after: null, contents: [{ name: 'User', is_user: true, mes: 'hi' }], actor: { user, session: A } });
    assert.ok(done.ok);
    await state(store, A, PINNED);

    const fresh = await startTab(store, { user, session: null });
    assert.notEqual(fresh.session, A);
    assert.deepEqual(await tabOverrides(store, fresh.session), PINNED);
    assert.deepEqual(await store.chats.pointer(fresh.session), await store.chats.pointer(A));
    assert.deepEqual(fresh.position, await store.chats.sessionPosition(A));

    await state(store, fresh.session, { 'view/Characters_PerPage': '10' });
    assert.equal((await tabOverrides(store, A))['view/Characters_PerPage'], '50');
    assert.equal((await tabOverrides(store, fresh.session))['view/Characters_PerPage'], '10');
});

test('the tab used last is the one started or used last', async () => {
    const store = await newStore();
    await startTab(store, { user, session: A });
    await state(store, A, { 'view/Characters_PerPage': 'A' });
    await startTab(store, { user, session: B });
    await state(store, B, { 'view/Characters_PerPage': 'B' });
    assert.equal(await startSource(store.lib), B);
    assert.equal((await tabOverrides(store, (await startTab(store, { user, session: null })).session))['view/Characters_PerPage'], 'B');

    await startTab(store, { user, session: A });
    assert.equal((await tabOverrides(store, (await startTab(store, { user, session: null })).session))['view/Characters_PerPage'], 'A');

    useTab(store.lib, B);
    assert.equal(await startSource(store.lib), B);
});

test('a tab the store has no statements for takes those of the tab used last; one that has some keeps them', async () => {
    const store = await newStore();
    await startTab(store, { user, session: A });
    await state(store, A, PINNED);
    await startTab(store, { user, session: B });
    assert.deepEqual(await tabOverrides(store, B), PINNED);
    await state(store, B, { 'view/panel/left/pinned': false });
    await startTab(store, { user, session: A });
    await startTab(store, { user, session: B });
    assert.equal((await tabOverrides(store, B))['view/panel/left/pinned'], false);
});

test('a tab leaving a session another tab holds keeps its place there when that session is the one used last', async () => {
    const store = await newStore();
    const [tree] = await store.people.trees([{ avatar }]);
    const treeSpeaker = (await store.people.byAvatar([avatar])).get(avatar) ?? null;
    await startTab(store, { user, session: A });
    const actor = { user, session: A };
    const appended = await store.chats.appendMessages({ tree, treeSpeaker, after: null, contents: ['a', 'b', 'c'].map(mes => ({ name: 'User', is_user: true, mes })), actor });
    assert.ok(appended.ok);
    assert.equal((await store.chats.step({ back: true, actor })).ok, true);
    await state(store, A, PINNED);
    const position = { length: 3, cursor: 2 };
    const left = await startTab(store, { user, session: null, from: A, position });
    assert.deepEqual(left.position, position);
    assert.deepEqual(await tabOverrides(store, left.session), PINNED);
});

test('with no tab before it, a new tab starts with nothing stated; a store with no record of use starts from its newest tab', async () => {
    const store = await newStore();
    const first = await startTab(store, { user, session: null });
    assert.deepEqual(await tabOverrides(store, first.session), {});
    assert.equal(await startSource(store.lib), first.session);

    const older = await newStore();
    await state(older, A, { 'view/Characters_PerPage': 'A' });
    await state(older, B, { 'view/Characters_PerPage': 'B' });
    assert.equal(await older.lib.entity(TYPE.tabUse, 'last'), null);
    assert.equal(await startSource(older.lib), B);
    assert.equal((await tabOverrides(older, (await startTab(older, { user, session: null })).session))['view/Characters_PerPage'], 'B');
});
