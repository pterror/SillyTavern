import { test, expect, beforeAll, afterAll } from 'bun:test';
import { connectionServer, pageAt } from './util/page-connection.js';

/** @type {Awaited<ReturnType<typeof connectionServer>>} */
let server;
/** @type {Awaited<ReturnType<typeof import('./converted-user.fixture.js').convertedUser>>} */
let user;
let previousDataRoot;

beforeAll(async () => {

    user = await (await import('./converted-user.fixture.js')).convertedUser('st-notices-state-test-');
    previousDataRoot = globalThis.DATA_ROOT;
    globalThis.DATA_ROOT = user.dataRoot;

    server = await connectionServer(user);
});

afterAll(async () => {
    await server.close();
    globalThis.DATA_ROOT = previousDataRoot;
    await user.close();
});

test('pushes `state` for its chat only on mergeMetadata from another session', async () => {
    const session = '0190a1b2-0000-7000-8000-0000000000c1';
    const page = pageAt(server.port, { session });
    await page.connect();
    try {
        const { chats, people } = user.store;
        const [tree] = await people.trees([{ avatar: 'Alice.png' }]);
        const { storedForm } = await import('../src/chat-engine.js');
        const made = await chats.appendMessages({
            tree, treeSpeaker: null, after: null,
            contents: [storedForm({ name: 'Alice', is_user: false, mes: 'Hello there.', extra: {}, send_date: Date.now() })],
            actor: { user: 'u', session },
        });
        expect(made.ok).toBe(true);
        const at = made.node_ids[0];
        expect(await chats.pointer(session)).toEqual({ tree, at });

        const isState = (/** @type {any} */ f) => f?.type === 'state';
        await chats.mergeMetadata({ tree, at, set: { hp: 3 }, unset: [], actor: { user: 'u', session } });
        expect(await page.gets(isState, 1000)).toBe(false);

        await chats.mergeMetadata({ tree, at, set: { scene: 'inn' }, unset: [], actor: { user: 'u', session: '0190a1b2-0000-7000-8000-0000000000ab' } });
        expect(await page.gets(isState)).toBe(true);
        const pushed = page.got.find(isState);
        expect(pushed.tree).toEqual({ avatar: 'Alice.png' });
        expect(pushed.at).toBe(at);
        expect(pushed.state).toEqual({ hp: 3, scene: 'inn', integrity: session });

        page.got.length = 0;
        const [otherTree] = await people.trees([{ avatar: 'Bob.png' }]);
        await chats.mergeMetadata({ tree: otherTree, at: null, set: { scene: 'road' }, unset: [], actor: { user: 'u', session: '0190a1b2-0000-7000-8000-0000000000ab' } });
        expect(await page.gets(isState, 1000)).toBe(false);
    } finally {
        page.close();
    }
});

test('sends `views` only after window.sync lists the session\'s views', async () => {
    const session = '0190a1b2-0000-7000-8000-0000000000d1';
    const page = pageAt(server.port, { session });
    await page.connect();
    try {
        const { RENDERED_VIEW } = await import('@st/protocol/name-styles');
        const { rootKey } = await import('@st/protocol');
        const isViews = (/** @type {any} */ f) => f?.type === 'views';
        expect(await page.gets(isViews, 500)).toBe(false);
        const synced = await page.act('window.sync', { held: {}, sessions: { [session]: { views: [RENDERED_VIEW] } } });
        expect(synced.ok).toBe(true);
        expect(await page.gets(isViews)).toBe(true);
        expect(page.got.find(isViews).read).toHaveProperty([rootKey(session, RENDERED_VIEW)]);
    } finally {
        page.close();
    }
});

test('pushes `state` without world_info after books.delete of the linked book', async () => {
    const session = '0190a1b2-0000-7000-8000-0000000000c2';
    const page = pageAt(server.port, { session });
    await page.connect();
    try {
        const { chats, people, lib } = user.store;
        const [tree] = await people.trees([{ avatar: 'Alice.png' }]);
        const { storedForm } = await import('../src/chat-engine.js');
        const made = await chats.appendMessages({
            tree, treeSpeaker: null, after: null,
            contents: [storedForm({ name: 'Alice', is_user: false, mes: 'Hi.', extra: {}, send_date: Date.now() })],
            actor: { user: 'u', session },
        });
        const at = made.node_ids[0];
        await lib.books.write('Doomed', { entries: {} });
        const isState = (/** @type {any} */ f) => f?.type === 'state';
        await chats.mergeMetadata({ tree, at, set: { world_info: 'Doomed' }, unset: [], actor: { user: 'u', session } });
        expect(await page.gets(isState, 1000)).toBe(false);
        expect(await lib.books.delete('Doomed')).toEqual({ characters: [], trees: [tree], choosers: [] });
        expect(await page.gets(isState)).toBe(true);
        const pushed = page.got.find(isState);
        expect(pushed.tree).toEqual({ avatar: 'Alice.png' });
        expect(pushed.at).toBe(at);
        expect(pushed.state.world_info).toBeUndefined();
    } finally {
        page.close();
    }
});

test('sends no empty library frame for a tags.create', async () => {
    const page = pageAt(server.port, { session: '0190a1b2-0000-7000-8000-0000000000c4' });
    await page.connect();
    try {
        await user.store.lib.tags.create({ id: 'state-stream-tag', name: 'State stream tag' }, { freeName: false });
        expect(await page.gets(f => f?.type === 'tags-changed')).toBe(true);
        await new Promise(resolve => setTimeout(resolve, 1000));
        expect(page.got.some(f => Object.keys(f).length === 0)).toBe(false);
    } finally {
        page.close();
    }
});
