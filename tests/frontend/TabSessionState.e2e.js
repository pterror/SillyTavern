import fs from 'node:fs';
import path from 'node:path';
import { request } from '@playwright/test';
import { test, expect } from './fixtures.js';
import { startServer } from '../e2e-st-server.js';
import { ACCOUNT_HANDLE, logIn } from '../e2e-accounts.js';
import { awaitLoaderGone } from './frontent-test-utils.js';

if (process.env.PLAYWRIGHT_CHROME_PATH) {
    test.use({ launchOptions: { executablePath: process.env.PLAYWRIGHT_CHROME_PATH } });
}

/** The view settings a tab's session keeps, by the name the page keeps each under in `viewStorage` */
const PINNED = 'panel/left/pinned';
const PAGE_SIZE = 'Characters_PerPage';
const SEARCH_OPEN = 'characterSearchFormVisible';

/**
 * A server of its own, on a copy of the seed's data, that the test can stop and start again at the same address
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
 * Waits until the page has started, with its controls bound.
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
        const { viewStorage } = window['stTest'].context();
        return {
            session: sessionStorage.getItem('st:tab-session'),
            pinned: viewStorage.getItem(pinned),
            pinChecked: /** @type {HTMLInputElement} */ (document.getElementById('lm_button_panel_pin')).checked,
            size: viewStorage.getItem(size),
            search: viewStorage.getItem(search),
        };
    }, [PINNED, PAGE_SIZE, SEARCH_OPEN]);
}

/**
 * Sets the tab's view settings as its controls do, and waits until the server keeps them.
 * @param {import('@playwright/test').Page} page
 * @param {{ pin?: boolean, size?: string, search?: string }} change
 */
async function setView(page, { pin, size, search }) {
    const names = [...(pin === undefined ? [] : [`view/${PINNED}`]), ...(size === undefined ? [] : [`view/${PAGE_SIZE}`]), ...(search === undefined ? [] : [`view/${SEARCH_OPEN}`])];
    const kept = names.map(name => page.waitForResponse(response => response.url().endsWith('/api/settings/state') && response.ok() && JSON.parse(response.request().postData() ?? '{}').name === name));
    await page.evaluate(([pin, size, search, sizeName, searchName]) => {
        const { viewStorage } = window['stTest'].context();
        const box = /** @type {HTMLInputElement} */ (document.getElementById('lm_button_panel_pin'));
        if (pin !== undefined && box.checked !== pin) box.click();
        if (size !== undefined) viewStorage.setItem(sizeName, size);
        if (search !== undefined) viewStorage.setItem(searchName, search);
    }, [pin, size, search, PAGE_SIZE, SEARCH_OPEN]);
    await Promise.all(kept);
}

test.describe('a tab session\'s state', () => {
    test.setTimeout(240000);

    test('a reload after a restart, with a new tab loaded first, comes back as the same session with its state', async ({ browser }) => {
        const server = await ownServer();
        try {
            const context = await browser.newContext({ baseURL: server.baseURL, storageState: server.storageState });
            const tab = await context.newPage();
            await opened(tab);
            await setView(tab, { pin: true, size: '50', search: 'true' });
            const before = await viewOf(tab);
            expect(before).toMatchObject({ pinned: 'true', pinChecked: true, size: '50', search: 'true' });

            // The tab's stream reconnects after the new tab has loaded, as a stream backing off from the restart does.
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

    test('a new tab starts as a copy of the tab used last: beside other tabs, after they all close, and after a restart', async ({ browser }) => {
        const server = await ownServer();
        try {
            const context = await browser.newContext({ baseURL: server.baseURL, storageState: server.storageState });
            const first = await context.newPage();
            await opened(first);
            await setView(first, { pin: true, size: '50', search: 'true' });

            const second = await context.newPage();
            await opened(second);
            const copied = await viewOf(second);
            expect(copied.session).not.toBe((await viewOf(first)).session);
            expect(copied).toMatchObject({ pinned: 'true', pinChecked: true, size: '50', search: 'true' });

            await setView(second, { size: '10' });
            await reloaded(first);
            expect(await viewOf(first)).toMatchObject({ size: '50' });
            await setView(second, { size: '25' });

            await first.close();
            await second.close();
            const third = await context.newPage();
            await opened(third);
            expect(await viewOf(third)).toMatchObject({ pinned: 'true', pinChecked: true, size: '25', search: 'true' });
            await setView(third, { search: 'false' });
            await third.close();

            await server.restart();
            const fourth = await context.newPage();
            await opened(fourth);
            expect(await viewOf(fourth)).toMatchObject({ pinned: 'true', pinChecked: true, size: '25', search: 'false' });
        } finally {
            await server.stop();
        }
    });
});
