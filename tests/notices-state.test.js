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
