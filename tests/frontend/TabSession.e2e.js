import { test, expect } from './fixtures.js';
import { testSetup } from './frontent-test-utils.js';

if (process.env.PLAYWRIGHT_CHROME_PATH) {
    test.use({ launchOptions: { executablePath: process.env.PLAYWRIGHT_CHROME_PATH } });
}

/**
 * The window's home session, the session old code acts for, and its tabs as the strip shows them.
 * @param {import('@playwright/test').Page} page
 */
async function windowState(page) {
    return page.evaluate(async () => {
        const { tabSession, sessionHeaderValue } = await import('/scripts/tab-session.js');
        const { newUi } = await import('/scripts/new-ui-page.js');
        return {
            home: tabSession(),
            old: sessionHeaderValue(),
            chat: newUi().tabs.chatSession(),
            tabs: [...document.querySelectorAll('#tab_strip .tab-strip > [role=tab]')].map(tab => ({ id: tab.getAttribute('data-tab'), title: tab.textContent })),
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
 * Opens Seraphina's chat in the window's chat tab, and waits until the strip names it.
 * @param {import('@playwright/test').Page} page
 */
async function openChat(page) {
    await page.evaluate(async () => {
        // @ts-ignore
        await stTest.context().openCharacterChat('default_Seraphina.png');
    });
    await expect(page.locator('#tab_strip .tab-strip > [role=tab]').first()).toContainText('Seraphina');
}

test('a new window starts with one empty tab, its old code acting for the window\'s own session', async ({ browser, baseURL }) => {
    const context = await browser.newContext({ baseURL });
    try {
        const first = await freshTab(context);
        expect((await windowState(first)).tabs.map(tab => tab.title)).toEqual(['New tab']);
        await openChat(first);
        const before = await windowState(first);
        expect(before.chat).not.toBeNull();
        expect(before.old).toBe(before.chat);
        expect(before.old).not.toBe(before.home);

        const second = await freshTab(context);
        await expect(second.locator('#tab_strip .tab-strip > [role=tab]')).toHaveCount(1);
        const copied = await windowState(second);
        expect(copied.tabs.map(tab => tab.title)).toEqual(['New tab']);
        expect(copied.home).not.toBe(before.home);
        expect(copied.chat).toBeNull();
        expect(copied.old).toBe(copied.home);
        expect(await windowState(first)).toEqual(before);
    } finally {
        await context.close();
    }
});

test('a duplicated window forks every session in its list', async ({ browser, baseURL }) => {
    const context = await browser.newContext({ baseURL });
    try {
        const original = await freshTab(context);
        await openChat(original);
        const before = await windowState(original);

        const duplicate = await tabWith(context, await tabStorage(original));
        await expect(duplicate.locator('#tab_strip .tab-strip > [role=tab]').first()).toContainText('Seraphina');
        const forked = await windowState(duplicate);
        expect(forked.home).not.toBe(before.home);
        expect(forked.chat).not.toBe(before.chat);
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

test('forks a duplicated window without Web Locks', async ({ browser, baseURL }) => {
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
        await expect.poll(async () => (await windowState(duplicate)).chat).not.toBe(before.chat);
        expect((await tabStorage(duplicate))['st:tab-token']).not.toBe(storage['st:tab-token']);

        expect(await windowState(original)).toEqual(before);
        expect((await tabStorage(original))['st:tab-token']).toBe(storage['st:tab-token']);
    } finally {
        await context.close();
    }
});

test('loads with a session only once the server starts the window, whether or not the stream connects', async ({ browser, baseURL }) => {
    const context = await browser.newContext({ baseURL });
    try {
        let startsRefused = 2;
        await context.route('**/api/chats/session/start', route => (startsRefused-- > 0 ? route.abort() : route.continue()));
        let streamDown = true;
        await context.route('**/api/characters/changes/stream*', route => (streamDown ? route.abort() : route.continue()));
        const page = await context.newPage();
        /** @type {{ path: string, session: string }[]} */
        const sent = [];
        page.on('request', r => {
            const session = r.headers()['x-st-session'];
            if (session !== undefined) sent.push({ path: new URL(r.url()).pathname, session });
        });
        await testSetup.awaitST({ page });

        expect(startsRefused).toBeLessThan(0);
        const { home, old } = await windowState(page);
        expect(home).not.toBeNull();
        expect(sent.filter(r => r.path !== '/api/chats/session/start' && r.session !== old && r.session !== home)).toEqual([]);

        const streamed = page.waitForResponse(r => new URL(r.url()).pathname === '/api/characters/changes/stream' && r.ok(), { timeout: 30000 });
        streamDown = false;
        expect(new URL((await streamed).url()).searchParams.get('session')).toBe(home);
        expect((await windowState(page)).home).toBe(home);
    } finally {
        await context.close();
    }
});
