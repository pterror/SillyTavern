import fs from 'node:fs';
import path from 'node:path';
import { request } from '@playwright/test';
import { test, expect } from './fixtures.js';
import { startServer } from '../e2e-st-server.js';
import { ACCOUNT_HANDLE, logIn } from '../e2e-accounts.js';
import { awaitLoaderGone, openCharactersPage } from './frontent-test-utils.js';

if (process.env.PLAYWRIGHT_CHROME_PATH) {
    test.use({ launchOptions: { executablePath: process.env.PLAYWRIGHT_CHROME_PATH } });
}

/** viewStore keys stored per tab session */
const PINNED = 'panel/left/pinned';
const PAGE_SIZE = 'character_list/page_size';
const SEARCH_OPEN = 'character_list/search_form_visible';

/**
 * Starts a private server on a copy of the seed data; `restart()` reuses its port
 */
async function ownServer() {
    const runRoot = /** @type {string} */ (process.env.ST_E2E_RUN_ROOT);
    const dataRoot = fs.mkdtempSync(path.join(runRoot, 'restarted-'));
    fs.cpSync(path.join(runRoot, 'seed'), dataRoot, { recursive: true, preserveTimestamps: true });
    let server = await startServer(dataRoot, { accounts: true });
    const api = await request.newContext({ baseURL: server.baseURL });
    await logIn(api, ACCOUNT_HANDLE);
    const storageState = await api.storageState();
    await api.dispose();
    return {
        baseURL: server.baseURL,
        storageState,
        async restart() {
            await server.stop();
            server = await startServer(dataRoot, { accounts: true, port: server.port });
        },
        stop: () => server.stop(),
    };
}

/**
 * Waits until #preloader is removed and the loader is gone.
 * @param {import('@playwright/test').Page} page
 */
async function started(page) {
    await page.waitForFunction('document.getElementById("preloader") === null', null, { timeout: 60000 });
    await awaitLoaderGone(page);
}

/** @param {import('@playwright/test').Page} page */
async function opened(page) {
    await page.goto('/');
    await started(page);
}

/** @param {import('@playwright/test').Page} page */
async function reloaded(page) {
    await page.reload();
    await started(page);
}

/** @param {import('@playwright/test').Page} page */
function viewOf(page) {
    return page.evaluate(([pinned, size, search]) => {
        const { viewStore } = window['stTest'].context();
        return {
            session: sessionStorage.getItem('st:tab-session'),
            pinned: viewStore.get(pinned),
            pinChecked: /** @type {HTMLInputElement} */ (document.getElementById('lm_button_panel_pin')).checked,
            size: viewStore.get(size),
            // The server stores a value equal to the default as absent.
            search: viewStore.get(search) ?? false,
        };
    }, [PINNED, PAGE_SIZE, SEARCH_OPEN]);
}

/**
 * Sets view settings after a Shift press (user activation) and waits for each /api/settings/state save.
 * @param {import('@playwright/test').Page} page
 * @param {{ pin?: boolean, size?: number, search?: boolean }} change
 */
async function setView(page, { pin, size, search }) {
    const names = [...(pin === undefined ? [] : [PINNED]), ...(size === undefined ? [] : [PAGE_SIZE]), ...(search === undefined ? [] : [SEARCH_OPEN])];
    const kept = names.map(name => page.waitForResponse(response => response.url().endsWith('/api/settings/state') && response.ok() && JSON.parse(response.request().postData() ?? '{}').name === name));
    await page.keyboard.press('Shift');
    await page.evaluate(([pin, size, search, sizeName, searchName]) => {
        const { viewStore } = window['stTest'].context();
        const box = /** @type {HTMLInputElement} */ (document.getElementById('lm_button_panel_pin'));
        if (pin !== undefined && box.checked !== pin) box.click();
        if (size !== undefined) viewStore.set(sizeName, size);
        if (search !== undefined) viewStore.set(searchName, search);
    }, [pin, size, search, PAGE_SIZE, SEARCH_OPEN]);
    await Promise.all(kept);
}

test.describe('tab session view state', () => {
    test.setTimeout(240000);

    test('reload after a server restart keeps the session and its view state when another tab loaded first', async ({ browser }) => {
        const server = await ownServer();
        try {
            const context = await browser.newContext({ baseURL: server.baseURL, storageState: server.storageState });
            const tab = await context.newPage();
            await opened(tab);
            await setView(tab, { pin: true, size: 50, search: true });
            const before = await viewOf(tab);
            expect(before).toMatchObject({ pinned: true, pinChecked: true, size: 50, search: true });

            // Aborts the tab's changes stream until `other` has loaded, as a stream backing off after the restart would.
            const stream = '**/api/characters/changes/stream**';
            await tab.route(stream, route => route.abort());
            await server.restart();
            const other = await (await browser.newContext({ baseURL: server.baseURL, storageState: server.storageState })).newPage();
            await opened(other);
            await tab.unroute(stream);
            await reloaded(tab);

            expect(await viewOf(tab)).toEqual(before);
            expect((await viewOf(other)).session).not.toBe(before.session);
        } finally {
            await server.stop();
        }
    });

    test('a new tab copies the view state of the last-used tab: beside others, after all close, after a restart', async ({ browser }) => {
        const server = await ownServer();
        try {
            const context = await browser.newContext({ baseURL: server.baseURL, storageState: server.storageState });
            const first = await context.newPage();
            await opened(first);
            await setView(first, { pin: true, size: 50, search: true });

            const second = await context.newPage();
            await opened(second);
            const copied = await viewOf(second);
            expect(copied.session).not.toBe((await viewOf(first)).session);
            expect(copied).toMatchObject({ pinned: true, pinChecked: true, size: 50, search: true });

            await setView(second, { size: 10 });
            await reloaded(first);
            expect(await viewOf(first)).toMatchObject({ size: 50 });
            await setView(second, { size: 25 });

            await first.close();
            await second.close();
            const third = await context.newPage();
            await opened(third);
            expect(await viewOf(third)).toMatchObject({ pinned: true, pinChecked: true, size: 25, search: true });
            await setView(third, { search: false });
            await third.close();

            await server.restart();
            const fourth = await context.newPage();
            await opened(fourth);
            expect(await viewOf(fourth)).toMatchObject({ pinned: true, pinChecked: true, size: 25, search: false });
        } finally {
            await server.stop();
        }
    });

    test('a new tab copies the tab last reported to /api/tab/used, including by a scroll, not one that only fetched', async ({ browser }) => {
        const server = await ownServer();
        try {
            const context = await browser.newContext({ baseURL: server.baseURL, storageState: server.storageState });
            const first = await context.newPage();
            await opened(first);
            await setView(first, { size: 50 });
            await openCharactersPage(first);
            const chatOpened = first.waitForResponse(r => new URL(r.url()).pathname === '/api/chats/open' && r.ok());
            await first.locator('.characters-page-rows .character_select').first().click();
            await chatOpened;
            const second = await context.newPage();
            await opened(second);
            const secondUsed = second.waitForResponse(r => new URL(r.url()).pathname === '/api/tab/used' && r.ok());
            await setView(second, { size: 10 });
            await secondUsed;

            /** @type {string[]} */
            const asked = [];
            first.on('request', r => asked.push(new URL(r.url()).pathname));
            const firstUsed = first.waitForResponse(r => new URL(r.url()).pathname === '/api/tab/used' && r.ok());
            await first.locator('#chat').hover();
            await first.mouse.wheel(0, -200);
            await firstUsed;
            expect(asked.filter(p => p.startsWith('/api/') && p !== '/api/tab/used')).toEqual([]);

            /** @type {string[]} */
            const secondReports = [];
            second.on('request', r => {
                if (new URL(r.url()).pathname === '/api/tab/used') secondReports.push(r.url());
            });
            const own = await second.evaluate(async () => {
                const { getRequestHeaders } = await import('/scripts/request-headers.js');
                const response = await fetch('/api/settings/get', { method: 'POST', headers: getRequestHeaders(), body: '{}' });
                return response.ok;
            });
            expect(own).toBe(true);

            const reconnected = second.waitForResponse(r => new URL(r.url()).pathname === '/api/characters/changes/stream' && r.ok(), { timeout: 60000 });
            await server.restart();
            await reconnected;
            expect(secondReports).toEqual([]);
            const third = await (await browser.newContext({ baseURL: server.baseURL, storageState: server.storageState })).newPage();
            await opened(third);
            expect(await viewOf(third)).toMatchObject({ size: 50 });
        } finally {
            await server.stop();
        }
    });
});
