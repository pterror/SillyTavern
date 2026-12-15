import { test, expect } from './fixtures.js';
import { testSetup, openCharactersPage } from './frontent-test-utils.js';

if (process.env.PLAYWRIGHT_CHROME_PATH) {
    test.use({ launchOptions: { executablePath: process.env.PLAYWRIGHT_CHROME_PATH } });
}

const PER_PAGE = 20;

/** @param {import('@playwright/test').Page} page */
async function appReady(page) {
    await page.evaluate(() => {
        window['__appReady'] = false;
        const { eventSource, eventTypes } = window['stTest'].context();
        eventSource.once(eventTypes.APP_READY, () => { window['__appReady'] = true; });
    });
    await page.waitForFunction(() => window['__appReady'], null, { timeout: 60000 });
}

/**
 * @param {import('@playwright/test').Page} page
 * @param {string[]} names
 * @returns {Promise<string[]>} their avatars
 */
function createCharacters(page, names) {
    return page.evaluate(async (names) => {
        const headers = window['stTest'].context().getRequestHeaders({ omitContentType: true });
        const avatars = [];
        for (const name of names) {
            const form = new FormData();
            form.set('ch_name', name);
            form.set('first_mes', 'Hello.');
            const response = await fetch('/api/characters/create', { method: 'POST', headers, body: form });
            if (!response.ok) throw new Error(`create failed: ${response.status}`);
            avatars.push((await response.text()).trim());
        }
        return avatars;
    }, names);
}

/**
 * Shows only characters named with `prefix`, A-Z, PER_PAGE to a page, in rows rather than the grid
 * @param {import('@playwright/test').Page} page
 * @param {string} prefix
 */
async function showOwnList(page, prefix) {
    await openCharactersPage(page);
    await page.evaluate(async ({ prefix, perPage }) => {
        const list = (await import('/scripts/characters-page.js')).charactersPageList();
        list.view.set('page_size', perPage);
        if (list.grid()) list.toggleGrid();
        list.setView({ text: prefix, sort: { field: 'name', order: 'asc' } });
    }, { prefix, perPage: PER_PAGE });
}

/** @param {import('@playwright/test').Page} page */
async function openList(page) {
    await openCharactersPage(page);
    const list = page.locator('.characters-page-rows');
    await expect.poll(async () => {
        const before = await list.evaluate(el => el.clientHeight);
        await page.waitForTimeout(100);
        return before > 100 && before === await list.evaluate(el => el.clientHeight);
    }).toBe(true);
}

/**
 * @param {import('@playwright/test').Page} page
 * @returns {Promise<{ row: string, offset: number } | null>} the row at the top of the list's view
 */
function topRow(page) {
    return page.locator('.characters-page-rows').evaluate((list) => {
        const top = list.getBoundingClientRect().top + list.clientTop;
        const row = [...list.querySelectorAll('[data-search-result-id]')].find(r => r.getBoundingClientRect().bottom > top);
        return row ? { row: row.querySelector('.ch_name')?.textContent?.trim() ?? '', offset: Math.round(row.getBoundingClientRect().top - top) } : null;
    });
}

/**
 * Scrolls the list as a person does, to put the row `name` near the top with part of it scrolled past
 * @param {import('@playwright/test').Page} page
 * @param {string} name
 */
async function scrollToRow(page, name) {
    const list = page.locator('.characters-page-rows');
    await list.hover();
    const by = await list.evaluate((list, name) => {
        const row = [...list.querySelectorAll('[data-search-result-id]')].find(r => r.querySelector('.ch_name')?.textContent?.trim() === name);
        if (!row) throw new Error(`no row ${name}`);
        return Math.round(row.getBoundingClientRect().top - list.getBoundingClientRect().top - list.clientTop + 17);
    }, name);
    await page.mouse.wheel(0, by);
    await expect.poll(() => topRow(page).then(place => place?.row)).toBe(name);
}

/** @param {import('@playwright/test').Page} page */
async function awaitPlaceStored(page) {
    const shown = await topRow(page);
    await expect.poll(() => page.evaluate(async () => {
        const { resolveSettings } = await import('./scripts/settings-state.js');
        const { session } = (await import('/scripts/characters-page.js')).charactersPageList().view;
        return (await resolveSettings({ names: ['character_list/place'], session }))['character_list/place']?.value ?? null;
    }).then(place => place && Math.abs(place.offset - (shown?.offset ?? 0)) <= 1 ? place.row : null)).toMatch(/^character:/);
}

/**
 * @param {import('@playwright/test').Page} page
 * @param {string} prefix
 * @param {number} count
 */
async function setUp(page, prefix, count) {
    await page.setViewportSize({ width: 1600, height: 500 });
    await testSetup.awaitST({ page });
    await appReady(page);
    const names = Array.from({ length: count }, (_, i) => `${prefix} M${String(i).padStart(2, '0')}`);
    const avatars = await createCharacters(page, names);
    await showOwnList(page, prefix);
    await page.reload();
    await appReady(page);
    await openList(page);
    await expect(page.locator('.characters-page-rows .character_select')).toHaveCount(PER_PAGE, { timeout: 30000 });
    await expect(page.locator('.characters-page-rows .character_select .ch_name').first()).toHaveText(names[0]);
    return { names, avatars };
}

for (const browserName of /** @type {const} */ (['chromium', 'firefox'])) {
    test(`${browserName}: a click in the main area leaves the list where it was`, async ({ page: chromiumPage, playwright, baseURL }) => {
        const firefox = browserName === 'firefox' ? await playwright.firefox.launch() : null;
        try {
            const page = firefox ? await (await firefox.newContext({ baseURL })).newPage() : chromiumPage;
            const { names } = await setUp(page, 'Reopen', PER_PAGE);
            await scrollToRow(page, names[4]);
            const before = await topRow(page);

            await page.locator('#sheld').click({ position: { x: 20, y: 300 } });

            await expect.poll(() => topRow(page)).toEqual(before);
            await page.waitForTimeout(1000);
            expect(await topRow(page)).toEqual(before);
        } finally {
            await firefox?.close();
        }
    });
}

test('rows above the view changing height do not move what is in view', async ({ page }) => {
    const { names } = await setUp(page, 'Grow', PER_PAGE);
    await scrollToRow(page, names[5]);
    const before = await topRow(page);
    await page.locator('.characters-page-rows').evaluate((list) => {
        for (const row of [...list.querySelectorAll('[data-search-result-id]')].slice(0, 3)) /** @type {HTMLElement} */ (row).style.minHeight = '200px';
    });
    await page.waitForTimeout(300);
    expect(await topRow(page)).toEqual(before);
});

test('a refresh lands on the same character at the same offset', async ({ page }) => {
    const { names } = await setUp(page, 'Refresh', 2 * PER_PAGE + 5);
    await page.locator('.characters-page-pagination button[aria-label="Next page"]').click();
    await expect(page.locator('.characters-page-rows .character_select .ch_name').first()).toHaveText(names[PER_PAGE]);
    await scrollToRow(page, names[PER_PAGE + 3]);
    const before = await topRow(page);
    await awaitPlaceStored(page);

    await page.reload();
    await appReady(page);
    await openList(page);
    await expect.poll(() => topRow(page)).toEqual(before);
});

test('a refresh after the list changed lands on the same character', async ({ page }) => {
    const { names, avatars } = await setUp(page, 'Moved', PER_PAGE);
    await scrollToRow(page, names[6]);
    const before = await topRow(page);
    await awaitPlaceStored(page);

    await createCharacters(page, Array.from({ length: 2 * PER_PAGE }, (_, i) => `Moved A${String(i).padStart(2, '0')}`));
    await page.reload();
    await appReady(page);
    await openList(page);
    await expect.poll(() => topRow(page)).toEqual(before);

    await awaitPlaceStored(page);
    await page.evaluate(async (avatar) => {
        const { getRequestHeaders } = await import('./script.js');
        const response = await fetch('/api/characters/delete', { method: 'POST', headers: getRequestHeaders(), body: JSON.stringify({ avatar_url: avatar, delete_chats: true }) });
        if (!response.ok) throw new Error(`delete failed: ${response.status}`);
    }, avatars[6]);
    await page.reload();
    await appReady(page);
    await openList(page);
    await expect.poll(() => topRow(page).then(place => place?.row)).toBe(names[7]);
});
