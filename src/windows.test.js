import assert from 'node:assert/strict';
import { afterEach, test } from 'bun:test';

import { emptyUser } from '../tests/converted-user.fixture.js';
import { deleteCharacters } from './bin.js';
import { userSays } from './chat-test-library.js';
import { FIELD, TYPE } from './library-codes.js';
import { readPlaces, writePlace } from './settings-places.js';
import { singlesOf } from './settings-cascade.js';
import { lastUsedTab } from './tab-use.js';
import { tabPorts } from './tab-ports.js';
import { recentHistoryPorts } from './recent-history-ports.js';
import { readTabAside, readTabStates, writeTabAside, writeTabState } from './tab-states.js';
import { tabsFeature } from '@st/tabs/server';
import { openReading } from '../engine/reads.js';
import { VIEW } from '@st/tabs/protocol';

const handle = 'u';
const card = JSON.stringify({ spec: 'chara_card_v2', spec_version: '2.0', data: { name: 'Aria', description: '', personality: '', scenario: '', mes_example: '', first_mes: '', alternate_greetings: [], tags: [], extensions: {} } });
const avatar = 'aria.png';

/** @type {(() => Promise<void>)[]} */
const cleanups = [];
afterEach(async () => {
    for (const cleanup of cleanups.splice(0)) await cleanup();
});

/** A library with the character Aria and a history she is in. */
async function newStore() {
    const { store, directories, close } = await emptyUser('st-windows-test-');
    cleanups.push(close);
    const aria = (await store.lib.writeCard({ avatar }, card)).id;
    const { tree } = await store.chats.start({ people: [{ character: aria }], actor: { user: handle } });
    /** @type {import('@st/server-ui').User} */
    const user = { handle, directories };
    // Test feature: its subject is the entity whose id is in tab state `look`.
    const look = {
        id: 'look',
        actsOnChat: false,
        subject: async (/** @type {unknown} */ _user, /** @type {string} */ session) => {
            const thing = (await readTabStates(store.lib, session)).look;
            if (typeof thing !== 'string') return null;
            const [entity] = await store.lib.entities([BigInt(thing)]);
            return entity && !entity.binned ? { name: entity.key } : /** @type {const} */ ('gone');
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
    /**
     * Appends `texts` in order at the session's pointer.
     * @returns {Promise<string[]>} their ids
     */
    const send = async (/** @type {string} */ session, /** @type {string[]} */ texts) => {
        const done = await store.chats.appendMessages({ tree, after: (await store.chats.pointer(session))?.at ?? null, contents: texts.map(mes => userSays('nobody', 'User', mes)), actor: { user: handle, session } });
        assert.ok(done.ok);
        return done.node_ids;
    };
    /** Opens the history in the window. */
    const open = (/** @type {string} */ home, /** @type {object} */ how = {}) => act(home, 'tabs.open', { history: String(tree), ...how });
    return { store, user, tabs, act, list, context, aria, tree, send, open };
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
    const places = await readPlaces(store, { session });
    return singlesOf(places.find(p => p.level === 'tab') ?? {});
}

test('window keeps its tabs; new window: one chat tab with the state of the last-used window\'s shown tab', async () => {
    const { store, user, tabs, list, send, open } = await newStore();
    const first = await tabs.startWindow(user, { home: null, from: null });
    assert.deepEqual((await list(first.home)).tabs.map(tab => tab.kind), ['chat']);
    assert.equal(first.chat, (await list(first.home)).tabs[0].session);
    await state(store, /** @type {string} */ (first.chat), { 'character_list/page_size': '10' });
    assert.equal('rejected' in await open(first.home), false);
    const chat = (await list(first.home)).tabs[0];
    assert.equal(chat.kind, 'chat');
    assert.deepEqual(chat.title?.people.map(person => person.name), ['Aria']);
    await send(/** @type {string} */ (chat.session), ['hi']);

    assert.deepEqual(await tabs.startWindow(user, { home: first.home, from: null }), { home: first.home, chat: chat.session });
    assert.equal(await lastUsedTab(store.lib), first.home);

    const second = await tabs.startWindow(user, { home: null, from: null });
    assert.deepEqual((await list(second.home)).tabs.map(tab => tab.kind), ['chat']);
    assert.deepEqual(await tabOverrides(store, second.home), { 'character_list/page_size': '10' });
    assert.deepEqual(await tabOverrides(store, /** @type {string} */ (second.chat)), { 'character_list/page_size': '10' });
    assert.equal(await store.lib.entity(TYPE.window, second.home) !== null, true);
});

test('duplicated window forks every session', async () => {
    const { store, user, tabs, list, send, open } = await newStore();
    const { home } = await tabs.startWindow(user, { home: null, from: null });
    await open(home);
    const chat = (await list(home)).tabs.find(tab => tab.kind === 'chat');
    await send(chat.session, ['a', 'b']);
    const copy = await tabs.startWindow(user, { home: null, from: home });
    assert.notEqual(copy.home, home);
    assert.notEqual(copy.chat, chat.session);
    assert.deepEqual(await store.chats.pointer(/** @type {string} */ (copy.chat)), await store.chats.pointer(chat.session));
    assert.deepEqual((await list(copy.home)).tabs.map(tab => tab.id), [chat.id]);
});

test('a closed chat tab reopens in its session; places stay in recent history', async () => {
    const { store, user, tabs, act, list, context, send, open } = await newStore();
    const { home } = await tabs.startWindow(user, { home: null, from: null });
    await open(home);
    const chat = (await list(home)).tabs.find(tab => tab.kind === 'chat');
    await send(chat.session, ['kept']);
    const entries = async () => (await recentHistoryPorts.entries(context(home), { of: 'all', search: '', character: null }, null, 50))?.entries.map(e => e.message.text);
    assert.deepEqual(await entries(), ['kept']);

    assert.equal('rejected' in await act(home, 'tabs.close', { id: chat.id }), false);
    assert.deepEqual(await entries(), ['kept']);
    assert.equal('rejected' in await act(home, 'tabs.reopen', {}), false);
    assert.equal((await list(home)).tabs.find(tab => tab.id === chat.id).session, chat.session);
    assert.notEqual(await store.chats.pointer(chat.session), null);
});

test('closing named chat tab keeps its session', async () => {
    const { store, user, tabs, act, list, send, open } = await newStore();
    const { home } = await tabs.startWindow(user, { home: null, from: null });
    await open(home);
    const chat = (await list(home)).tabs.find(tab => tab.kind === 'chat');
    await send(chat.session, ['hi']);
    await store.chats.nameSession({ session: chat.session, name: 'Kept', actor: { user: handle, session: chat.session } });
    await act(home, 'tabs.close', { id: chat.id });
    assert.notEqual(await store.chats.sessionId(chat.session), null);
    assert.notEqual(await store.chats.pointer(chat.session), null);
});

test('closing chat tabs of deleted histories, in every window', async () => {
    const { store, user, tabs, list, tree, send, open } = await newStore();
    const one = await tabs.startWindow(user, { home: null, from: null });
    await open(one.home);
    await send((await list(one.home)).tabs[0].session, ['hi']);
    const two = await tabs.startWindow(user, { home: null, from: null });
    await open(two.home);
    assert.ok((await store.chats.deleteStart({ tree, actor: { user: handle } })).ok);
    await tabs.historiesDeleted(user, [String(tree)]);
    for (const { home } of [one, two]) {
        const view = await list(home);
        assert.deepEqual(view.tabs, []);
        assert.equal(view.active, null);
    }
});

test('a chat opens at the message asked for, at its start, or where the tab was last in it', async () => {
    const { store, user, tabs, list, aria, tree, send, open } = await newStore();
    const { home } = await tabs.startWindow(user, { home: null, from: null });
    await open(home);
    const { session } = (await list(home)).tabs[0];
    const shown = async () => {
        const { tabs: all, active } = await list(home);
        return /** @type {import('@st/tabs/protocol').Tab} */ (all.find(tab => tab.id === active));
    };
    const at = async () => (await store.chats.pointer(/** @type {string} */ ((await shown()).session)))?.at;
    const [first] = await send(session, ['one']);
    await store.chats.goTo({ tree, node_id: null, actor: { user: handle, session } });
    const [last] = await send(session, ['two']);
    await open(home, { at: first });
    assert.equal(await at(), first);
    await open(home);
    assert.equal(await at(), first);

    const elsewhere = await store.chats.start({ people: [], actor: { user: handle } });
    await open(home, { history: String(elsewhere.tree) });
    assert.deepEqual((await shown()).title, { history: String(elsewhere.tree), name: null, people: [], picture: { images: [], collage: false } });
    await open(home, { at: last });
    assert.equal(await at(), last);
    await open(home, { at: null });
    assert.equal(await at(), null);

    assert.deepEqual(await open(home, { at: 'elsewhere' }), { rejected: 'That message is gone.', changed: [VIEW] });
    assert.deepEqual(await open(home, { history: String(aria) }), {
        rejected: 'What you were at is gone.',
        changed: [VIEW],
    });
    assert.equal((await store.chats.pointer(session))?.tree, tree);
});

test('a chat is started in the window\'s chat tab, made if there is none', async () => {
    const { store, tabs, act, list, user, aria } = await newStore();
    const { home } = await tabs.startWindow(user, { home: null, from: null });
    const start = (/** @type {object} */ held) => act(home, 'tabs.startChat', { people: [{ character: String(aria), muted: true }], hold: held });
    assert.equal('rejected' in await start({ scenario: 'At sea.' }), false);
    const { session, title } = (await list(home)).tabs[0];
    assert.deepEqual(title?.people.map(person => person.id), [String(aria)]);
    const at = await store.chats.pointer(session);
    assert.equal(at?.at, null);
    assert.equal((await store.chats.held(at.tree, null)).scenario, 'At sea.');
    assert.deepEqual(await act(home, 'tabs.startChat', { people: [{ character: '999999', muted: false }], hold: {} }), { rejected: 'That character is gone.', changed: [VIEW] });
    assert.deepEqual(await store.chats.pointer(session), at);
});

test('a chat tab is titled by who is there and what the chat is called', async () => {
    const { store, user, tabs, list, aria, tree, open } = await newStore();
    const { home } = await tabs.startWindow(user, { home: null, from: null });
    await open(home);
    await store.lib.store.commit([{ kind: 'textValue', entity: tree, field: FIELD.name, text: 'The inn' }]);
    assert.deepEqual((await list(home)).tabs[0].title, {
        history: String(tree), name: 'The inn', people: [{ id: String(aria), name: 'Aria' }], picture: { images: [{ url: 'img/ai4.png', still: null }], collage: false },
    });
});

test('page state and aside: kept with session, copied with window, taken up by the next tab of the closed page', async () => {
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
    await act(home, 'tabs.openPage', { page: 'help', from: null });
    const next = (await list(home)).tabs[1];
    assert.notEqual(next.session, page.session);
    assert.deepEqual(await readTabStates(store.lib, next.session), { help: 'hotkeys' });
});

test('page with deleted subject closes in every window and drops its state', async () => {
    const { store, user, tabs, act, list, aria } = await newStore();
    /** @type {Promise<void>} */
    let checked = Promise.resolve();
    store.lib.store.watch((/** @type {unknown} */ changes) => {
        checked = tabs.storeChanged(user, changes);
    });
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

    await deleteCharacters(store, user.directories, [aria], {
        along: { alone: true, afterOthers: false, states: [], lorebooks: [] },
        actor: { user: handle },
    });
    await checked;
    for (const { home } of [one, two]) assert.deepEqual((await list(home)).tabs.map(tab => tab.page), [null, 'help']);
    for (const { session } of [page, copied]) assert.equal(await store.lib.entity(TYPE.tabState, session), null);
});

test('window change reads state left by the previous change, not the caller snapshot', async () => {
    const { user, tabs, act, list, open } = await newStore();
    const { home } = await tabs.startWindow(user, { home: null, from: null });
    await open(home);
    const caller = openReading();
    assert.equal((await caller.run(() => list(home))).tabs.length, 1);
    await act(home, 'tabs.openPage', { page: 'help', from: null });
    const chat = (await list(home)).tabs.find(tab => tab.kind === 'chat');
    await caller.run(() => act(home, 'tabs.close', { id: chat.id }));
    caller.end();
    assert.deepEqual((await list(home)).tabs.map(tab => tab.page), ['help']);
});
