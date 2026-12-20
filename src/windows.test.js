import assert from 'node:assert/strict';
import { afterAll, test } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { write as writeCardIntoPng } from './character-card-parser.js';
import { testTmpdir } from '../tests/util/temp-run-root.js';
import { TYPE } from './library-codes.js';
import { writeJson } from './json-entities.js';
import { readPlaces, writePlace } from './settings-places.js';
import { singlesOf } from './settings-cascade.js';
import { startSource } from './tab-start.js';
import { tabPorts } from './tab-ports.js';
import { recentHistoryPorts } from './recent-history-ports.js';
import { readTabAside, readTabStates, writeTabAside, writeTabState } from './tab-states.js';
import { tabsFeature } from '@st/tabs/server';
import { openReading } from '../engine/reads.js';
import { VIEW } from '@st/tabs/protocol';

const stores = await import('./user-stores.js');
const { loadEngine } = await import('../engine/load.js');
const engineBinding = loadEngine().binding;
stores.setStoreEngine(() => engineBinding);
afterAll(() => stores.closeUserStores());

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const handle = 'u';
const card = JSON.stringify({ spec: 'chara_card_v2', spec_version: '2.0', name: 'Aria', data: { name: 'Aria', first_mes: '', alternate_greetings: [], extensions: {} } });
const avatar = 'aria.png';

async function newStore() {
    const root = fs.mkdtempSync(path.join(testTmpdir(), 'st-windows-test-'));
    const directories = { characters: path.join(root, 'characters'), chats: path.join(root, 'chats'), root, files: path.join(root, 'user', 'files') };
    for (const dir of [directories.characters, directories.chats, directories.files]) fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(directories.characters, avatar), writeCardIntoPng(fs.readFileSync(path.join(__dirname, '..', 'public', 'img', 'ai4.png')), card));
    const store = await stores.userStore(directories, handle);
    await store.lib.writeCard(directories, avatar, card);
    /** @type {import('@st/server-ui').User} */
    const user = { handle, directories: /** @type {any} */ (directories) };
    // Test feature: its subject is the entity whose id is in tab state `look`.
    const look = {
        id: 'look',
        actsOnChat: false,
        subject: async (/** @type {unknown} */ _user, /** @type {string} */ session) => {
            const thing = (await readTabStates(store.lib, session)).look;
            if (typeof thing !== 'string') return null;
            const [entity] = await store.lib.entities([BigInt(thing)]);
            return entity ? { name: entity.key } : /** @type {const} */ ('gone');
        },
    };
    const tabs = tabsFeature(tabPorts, [{ id: 'help', actsOnChat: false }, look]);
    const context = (/** @type {string} */ session) => ({ user, session, actsFor: session, device: null, chat: null, upload: null });
    const act = (/** @type {string} */ home, /** @type {string} */ type, /** @type {unknown} */ payload) => tabs.feature.actions[type](context(home), payload);
    /** Content tabs only. */
    const list = async (/** @type {string} */ home) => {
        const view = /** @type {import('@st/tabs/protocol').ListView} */ (await tabs.feature.views[VIEW](context(home)));
        return { ...view, tabs: view.tabs.filter(tab => tab.kind !== 'layout') };
    };
    const [tree] = await store.people.trees([{ avatar }]);
    const treeSpeaker = (await store.people.byAvatar([avatar])).get(avatar) ?? null;
    /** Appends `texts` in order at the session's pointer. */
    const send = async (/** @type {string} */ session, /** @type {string[]} */ texts) => {
        const done = await store.chats.appendMessages({ tree, treeSpeaker, after: (await store.chats.pointer(session))?.at ?? null, contents: texts.map(mes => ({ name: 'User', is_user: true, mes })), actor: { user: handle, session } });
        assert.ok(done.ok);
    };
    return { store, user, tabs, act, list, context, tree, send };
}

/**
 * @param {any} store
 * @param {string} session
 * @param {Record<string, unknown>} set
 */
const state = (store, session, set) => writePlace(store, { level: 'tab', id: session }, { set }, { actor: { user: handle, session } });

/**
 * @param {any} store
 * @param {string} session
 */
async function tabOverrides(store, session) {
    const places = await readPlaces(store, { statements: {} }, { session });
    return singlesOf(places.find(p => p.level === 'tab') ?? {});
}

test("window keeps its tabs; new window: one chat tab with the state of the last-used window's shown tab", async () => {
    const { store, user, tabs, act, list, send } = await newStore();
    const first = await tabs.startWindow(user, { home: null, from: null });
    assert.deepEqual((await list(first.home)).tabs.map(tab => tab.kind), ['chat']);
    assert.equal(first.chat, (await list(first.home)).tabs[0].session);
    await state(store, /** @type {string} */ (first.chat), { 'character_list/page_size': '10' });
    assert.equal('rejected' in await act(first.home, 'tabs.open', { chat: { avatar }, go: { opening: true } }), false);
    const chat = (await list(first.home)).tabs[0];
    assert.equal(chat.kind, 'chat');
    assert.equal(chat.title?.name, 'Aria');
    await send(/** @type {string} */ (chat.session), ['hi']);

    assert.deepEqual(await tabs.startWindow(user, { home: first.home, from: null }), { home: first.home, chat: chat.session });
    assert.equal(await startSource(store.lib), first.home);

    const second = await tabs.startWindow(user, { home: null, from: null });
    assert.deepEqual((await list(second.home)).tabs.map(tab => tab.kind), ['chat']);
    assert.deepEqual(await tabOverrides(store, second.home), { 'character_list/page_size': '10' });
    assert.deepEqual(await tabOverrides(store, /** @type {string} */ (second.chat)), { 'character_list/page_size': '10' });
    assert.equal(await store.lib.entity(TYPE.window, second.home) !== null, true);
});

test('duplicated window forks every session', async () => {
    const { store, user, tabs, act, list, send } = await newStore();
    const { home } = await tabs.startWindow(user, { home: null, from: null });
    await act(home, 'tabs.open', { chat: { avatar }, go: { opening: true } });
    const chat = (await list(home)).tabs.find(tab => tab.kind === 'chat');
    await send(chat.session, ['a', 'b']);
    const copy = await tabs.startWindow(user, { home: null, from: home });
    assert.notEqual(copy.home, home);
    assert.notEqual(copy.chat, chat.session);
    assert.deepEqual(await store.chats.pointer(/** @type {string} */ (copy.chat)), await store.chats.pointer(chat.session));
    assert.deepEqual((await list(copy.home)).tabs.map(tab => tab.id), [chat.id]);
});

test('closing chat tab deletes its session; places stay in recent history', async () => {
    const { store, user, tabs, act, list, context, send } = await newStore();
    const { home } = await tabs.startWindow(user, { home: null, from: null });
    await act(home, 'tabs.open', { chat: { avatar }, go: { opening: true } });
    const chat = (await list(home)).tabs.find(tab => tab.kind === 'chat');
    await send(chat.session, ['kept']);
    const entries = async () => (await recentHistoryPorts.entries(context(home), 'all', null, 50))?.entries.map(e => e.message.text);
    assert.deepEqual(await entries(), ['kept']);

    assert.equal('rejected' in await act(home, 'tabs.close', { id: chat.id }), false);
    assert.equal(await store.chats.sessionId(chat.session), null);
    assert.deepEqual(await entries(), ['kept']);
});

test('closing named chat tab keeps its session', async () => {
    const { store, user, tabs, act, list, send } = await newStore();
    const { home } = await tabs.startWindow(user, { home: null, from: null });
    await act(home, 'tabs.open', { chat: { avatar }, go: { opening: true } });
    const chat = (await list(home)).tabs.find(tab => tab.kind === 'chat');
    await send(chat.session, ['hi']);
    await store.chats.nameSession({ session: chat.session, name: 'Kept', actor: { user: handle, session: chat.session } });
    await act(home, 'tabs.close', { id: chat.id });
    assert.notEqual(await store.chats.sessionId(chat.session), null);
    assert.notEqual(await store.chats.pointer(chat.session), null);
});

test('deleting character tree closes its chat tabs in every window', async () => {
    const { store, user, tabs, act, list, tree, send } = await newStore();
    const one = await tabs.startWindow(user, { home: null, from: null });
    await act(one.home, 'tabs.open', { chat: { avatar }, go: { opening: true } });
    await send((await list(one.home)).tabs[0].session, ['hi']);
    const two = await tabs.startWindow(user, { home: null, from: null });
    await act(two.home, 'tabs.open', { chat: { avatar }, go: { opening: true } });
    await store.lib.deleteEntity(TYPE.character, avatar, { keepChats: true });
    await tabs.treeDeleted(user, String(tree));
    for (const { home } of [one, two]) {
        const view = await list(home);
        assert.deepEqual(view.tabs, []);
        assert.equal(view.active, null);
    }
});

test('no tabUse record: new window starts from newest tab with statements', async () => {
    const { store } = await newStore();
    const A = '0190a1b2-0000-7000-8000-00000000000a';
    const B = '0190a1b2-0000-7000-8000-00000000000b';
    await state(store, A, { 'character_list/page_size': 'A' });
    await state(store, B, { 'character_list/page_size': 'B' });
    assert.equal(await store.lib.entity(TYPE.tabUse, 'last'), null);
    assert.equal(await startSource(store.lib), B);
});

test('page state and aside: kept with session, copied with window, deleted with tab', async () => {
    const { store, user, tabs, act, list } = await newStore();
    const { home } = await tabs.startWindow(user, { home: null, from: null });
    await act(home, 'tabs.openPage', { page: 'help', from: null });
    const page = (await list(home)).tabs[1];
    await writeTabState(store.lib, page.session, 'help', 'hotkeys');
    await writeTabAside(store.lib, page.session, 'image', 'data:image/png;base64,AA==');
    assert.deepEqual(await readTabStates(store.lib, page.session), { help: 'hotkeys' });
    assert.equal(await readTabAside(store.lib, page.session, 'image'), 'data:image/png;base64,AA==');

    const copy = await tabs.startWindow(user, { home: null, from: home });
    const copied = (await list(copy.home)).tabs[1];
    assert.notEqual(copied.session, page.session);
    assert.deepEqual(await readTabStates(store.lib, copied.session), { help: 'hotkeys' });
    assert.equal(await readTabAside(store.lib, copied.session, 'image'), 'data:image/png;base64,AA==');

    assert.equal('rejected' in await act(home, 'tabs.close', { id: page.id }), false);
    assert.deepEqual(await readTabStates(store.lib, page.session), {});
    assert.equal(await store.lib.entity(TYPE.tabState, page.session), null);
    assert.equal(await readTabAside(store.lib, page.session, 'image'), null);
    assert.deepEqual(await readTabStates(store.lib, copied.session), { help: 'hotkeys' });
});

test('page with deleted subject closes in every window and drops its state', async () => {
    const { store, user, tabs, act, list } = await newStore();
    /** @type {Promise<void>} */
    let checked = Promise.resolve();
    store.lib.store.watch((/** @type {unknown} */ changes) => {
        checked = tabs.storeChanged(user, changes);
    });
    const [aria] = await store.lib.ids(TYPE.character, [avatar]);
    const one = await tabs.startWindow(user, { home: null, from: null });
    await act(one.home, 'tabs.openPage', { page: 'help', from: null });
    await act(one.home, 'tabs.openPage', { page: 'look', from: null });
    const page = (await list(one.home)).tabs.find(tab => tab.page === 'look');
    await writeTabState(store.lib, page.session, 'look', String(aria));
    const two = await tabs.startWindow(user, { home: null, from: one.home });
    await act(two.home, 'tabs.activate', { id: (await list(two.home)).tabs.find(tab => tab.page === 'help')?.id });
    const copied = (await list(two.home)).tabs.find(tab => tab.page === 'look');
    assert.equal(copied.subject, avatar);
    await checked;

    await store.lib.deleteEntity(TYPE.character, avatar);
    await checked;
    for (const { home } of [one, two]) assert.deepEqual((await list(home)).tabs.map(tab => tab.page), [null, 'help']);
    for (const { session } of [page, copied]) assert.equal(await store.lib.entity(TYPE.tabState, session), null);
});

test('window change reads state left by the previous change, not the caller snapshot', async () => {
    const { user, tabs, act, list } = await newStore();
    const { home } = await tabs.startWindow(user, { home: null, from: null });
    await act(home, 'tabs.open', { chat: { avatar }, go: { opening: true } });
    const caller = openReading();
    assert.equal((await caller.run(() => list(home))).tabs.length, 1);
    await act(home, 'tabs.openPage', { page: 'help', from: null });
    const chat = (await list(home)).tabs.find(tab => tab.kind === 'chat');
    await caller.run(() => act(home, 'tabs.close', { id: chat.id }));
    caller.end();
    assert.deepEqual((await list(home)).tabs.map(tab => tab.page), ['help']);
});

test('a window kept in an older field is converted on its first read, which deletes the older field', async () => {
    const { store, user, tabs, act, list } = await newStore();
    const home = '0190a1b2-0000-7000-8000-0000000000c1';
    const group = (/** @type {string} */ id, /** @type {string} */ tab) => ({ type: 'group', id, tabs: [{ id: tab, kind: 'new' }], active: tab });
    await writeJson(store.lib, TYPE.window, home, 'areas', {
        areas: { main: group('m', 'a'), left: null, right: group('r', 'b'), bottom: null },
        shown: { left: false, right: true, bottom: false },
        size: { left: 320, right: 400, bottom: 320 },
        focus: 'r',
        listOpen: false,
        lastChat: null,
        placed: {},
        recent: ['b', 'a'],
    });
    await tabs.startWindow(user, { home, from: null });
    const view = await list(home);
    assert.deepEqual(view.tabs.map(tab => [tab.id, tab.group]), [['a', 'm'], ['b', 'r']]);
    assert.equal(view.focus, 'r');
    assert.deepEqual((await store.lib.entity(TYPE.window, home))?.values.map(v => v.field), ['grid']);
    await act(home, 'tabs.activate', { id: 'a' });
    assert.equal((await list(home)).focus, 'm');
});
