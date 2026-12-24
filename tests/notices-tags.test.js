import { test, expect, beforeAll, afterAll } from 'bun:test';
import { connectionServer, pageAt } from './util/page-connection.js';

/** @type {Awaited<ReturnType<typeof connectionServer>>} */
let server;
/** @type {Awaited<ReturnType<typeof import('./converted-user.fixture.js').emptyUser>>} */
let user;
let previousDataRoot;

beforeAll(async () => {

    user = await (await import('./converted-user.fixture.js')).emptyUser('st-notices-tags-test-');
    previousDataRoot = globalThis.DATA_ROOT;
    globalThis.DATA_ROOT = user.dataRoot;

    server = await connectionServer(user);
});

afterAll(async () => {
    await server.close();
    globalThis.DATA_ROOT = previousDataRoot;
    await user.close();
});

/** @returns {Promise<ReturnType<typeof pageAt>>} */
async function openPage() {
    const page = pageAt(server.port, { session: '0190a1b2-0000-7000-8000-0000000000a1' });
    await page.connect();
    return page;
}

test('sends tags-changed for each tags.create', async () => {
    const page = await openPage();
    try {
        const { tags } = user.store.lib;
        const tagsChanged = (/** @type {any} */ f) => f?.type === 'tags-changed';

        await tags.create({ id: 'stream-tag', name: 'Stream tag' }, { freeName: false });
        expect(await page.gets(tagsChanged)).toBe(true);

        page.got.length = 0;
        await tags.create({ id: 'stream-tag-2', name: 'Another' }, { freeName: false });
        expect(await page.gets(tagsChanged)).toBe(true);
    } finally {
        page.close();
    }
});

test('sends no tags-changed for a writeCard commit', async () => {
    const page = await openPage();
    try {
        await user.store.lib.writeCard(user.directories, 'Plain.png', JSON.stringify({ name: 'Plain', data: { name: 'Plain' } }));
        expect(await page.gets(f => Object.keys(f).length === 0)).toBe(true);
        expect(page.got.some(f => f?.type === 'tags-changed')).toBe(false);
    } finally {
        page.close();
    }
});

test('sends views-changed and no empty library frame for saved view writes', async () => {
    const views = await import('../src/saved-views.js');
    const page = await openPage();
    try {
        const view = { conditions: [{ field: 'name', op: 'contains', value: 'a' }], ranges: { tokens: { min: 1 } }, fav: true };
        const made = await views.createSavedView(user.directories, { name: 'V', view });
        await views.changeSavedView(user.directories, made.id, { view: { ...view, conditions: [{ field: 'name', op: 'not_contains', value: 'b' }] } });
        await views.deleteSavedView(user.directories, made.id);
        expect(await page.gets(f => f?.type === 'views-changed')).toBe(true);
        await new Promise(resolve => setTimeout(resolve, 1000));
        expect(page.got.some(f => Object.keys(f).length === 0)).toBe(false);
        await user.store.lib.writeCard(user.directories, 'AfterViews.png', JSON.stringify({ name: 'AfterViews', data: { name: 'AfterViews' } }));
        expect(await page.gets(f => Object.keys(f).length === 0)).toBe(true);
    } finally {
        page.close();
    }
});
