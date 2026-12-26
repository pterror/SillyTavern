import { test, expect } from './fixtures.js';
import { betweenConnection } from './connection.js';
import { beginWith, seraphina, testSetup, windowTabs } from './frontent-test-utils.js';

if (process.env.PLAYWRIGHT_CHROME_PATH) {
    test.use({ launchOptions: { executablePath: process.env.PLAYWRIGHT_CHROME_PATH } });
}

/**
 * Returns the window's session, the one old code acts for and the #tab_strip tabs.
 * @param {import('@playwright/test').Page} page
 */
async function windowState(page) {
    return page.evaluate(async () => {
        const { actingSession, connected } = await import('/scripts/request-headers.js');
        return {
            home: connected.session.home(),
            acting: actingSession(),
            tabs: [...document.querySelectorAll('#tab_strip .layout-group > [data-kit=tabs] [role=tablist] > [role=tab]')].map(tab => ({ id: tab.querySelector('[data-part=tab-label]')?.getAttribute('data-item') ?? null, title: tab.querySelector('[data-part=title]')?.textContent ?? '' })),
        };
    });
}

/** @param {import('@playwright/test').Page} page */
async function tabStorage(page) {
    return page.evaluate(() => Object.fromEntries(Object.keys(sessionStorage).filter(k => k.startsWith('st:tab-')).map(k => [k, sessionStorage.getItem(k)])));
}

/**
 * @param {import('@playwright/test').BrowserContext} context
 * @param {Record<string, string>} storage
 */
async function tabWith(context, storage) {
    const page = await context.newPage();
    await page.addInitScript((s) => {
        if (sessionStorage.getItem('st:tab-session') !== null) return;
        for (const [k, v] of Object.entries(s)) sessionStorage.setItem(k, v);
    }, storage);
    await testSetup.awaitST({ page });
    return page;
}

/** @param {import('@playwright/test').BrowserContext} context */
async function freshTab(context) {
    const page = await context.newPage();
    await testSetup.awaitST({ page });
    return page;
}

/**
 * Goes to the start with Seraphina and waits until the first #tab_strip tab names her.
 * @param {import('@playwright/test').Page} page
 */
async function openChat(page) {
    await beginWith(page, [await seraphina(page)]);
    await expect(windowTabs(page).first()).toContainText('Seraphina');
}

test('a new window gets its own session and one chat tab, which old code acts for', async ({ browser, baseURL }) => {
    const context = await browser.newContext({ baseURL });
    try {
        const first = await freshTab(context);
        expect((await windowState(first)).tabs.map(tab => tab.title)).toEqual(['New tab']);
        await openChat(first);
        const before = await windowState(first);
        expect(before.acting).not.toBe(before.home);

        const second = await freshTab(context);
        await expect(windowTabs(second)).toHaveCount(1);
        const copied = await windowState(second);
        expect(copied.tabs.map(tab => tab.title)).toEqual(['New tab']);
        expect(copied.home).not.toBe(before.home);
        expect(copied.acting).not.toBe(before.acting);
        expect(copied.acting).not.toBe(copied.home);
        expect(await windowState(first)).toEqual(before);
    } finally {
        await context.close();
    }
});

test('a duplicated window forks the home and chat sessions and keeps the tabs', async ({ browser, baseURL }) => {
    const context = await browser.newContext({ baseURL });
    try {
        const original = await freshTab(context);
        await openChat(original);
        const before = await windowState(original);

        const duplicate = await tabWith(context, await tabStorage(original));
        await expect(windowTabs(duplicate).first()).toContainText('Seraphina');
        const forked = await windowState(duplicate);
        expect(forked.home).not.toBe(before.home);
        expect(forked.acting).not.toBe(before.acting);
        expect(forked.tabs).toEqual(before.tabs);
        expect(await windowState(original)).toEqual(before);
    } finally {
        await context.close();
    }
});

/** @param {import('@playwright/test').BrowserContext} context */
async function withoutWebLocks(context) {
    await context.addInitScript(() => {
        Object.defineProperty(navigator, 'locks', { configurable: true, value: undefined });
    });
}

test('forks a duplicated window and st:tab-token without navigator.locks', async ({ browser, baseURL }) => {
    const context = await browser.newContext({ baseURL });
    try {
        await withoutWebLocks(context);
        const original = await freshTab(context);
        expect(await original.evaluate(() => navigator.locks)).toBeUndefined();
        await openChat(original);
        const before = await windowState(original);
        const storage = await tabStorage(original);

        const duplicate = await tabWith(context, storage);
        expect(await duplicate.evaluate(() => navigator.locks)).toBeUndefined();
        await expect.poll(async () => (await windowState(duplicate)).home).not.toBe(before.home);
        await expect.poll(async () => (await windowState(duplicate)).acting).not.toBe(before.acting);
        expect((await tabStorage(duplicate))['st:tab-token']).not.toBe(storage['st:tab-token']);

        expect(await windowState(original)).toEqual(before);
        expect((await tabStorage(original))['st:tab-token']).toBe(storage['st:tab-token']);
    } finally {
        await context.close();
    }
});

test('retries /api/chats/session/start and sends only its own sessions, with or without a connection', async ({ browser, baseURL }) => {
    const context = await browser.newContext({ baseURL });
    try {
        let startsRefused = 2;
        await context.route('**/api/chats/session/start', route => (startsRefused-- > 0 ? route.abort() : route.continue()));
        const between = await betweenConnection(context);
        between.down = true;
        const page = await context.newPage();
        /** @type {{ path: string, session: string }[]} */
        const sent = [];
        page.on('request', r => {
            const session = r.headers()['x-st-session'];
            if (session !== undefined) sent.push({ path: new URL(r.url()).pathname, session });
        });
        await testSetup.awaitST({ page });

        expect(startsRefused).toBeLessThan(0);
        const { home, acting } = await windowState(page);
        expect(home).not.toBeNull();
        expect(sent.filter(r => r.path !== '/api/chats/session/start' && r.session !== acting && r.session !== home)).toEqual([]);

        between.down = false;
        await expect.poll(() => between.hellos.at(-1)?.session, { timeout: 60000 }).toBe(home);
        expect((await windowState(page)).home).toBe(home);
    } finally {
        await context.close();
    }
});
