import { test, expect } from './fixtures.js';
import { testSetup, openCharactersPage } from './frontent-test-utils.js';

if (process.env.PLAYWRIGHT_CHROME_PATH) {
    test.use({ launchOptions: { executablePath: process.env.PLAYWRIGHT_CHROME_PATH } });
}

async function awaitAppReady(page) {
    await page.evaluate(() => new Promise(resolve => {
        const { eventSource, eventTypes } = window['stTest'].context();
        eventSource.once(eventTypes.APP_READY, resolve);
    }));
}

/**
 * @param {import('@playwright/test').Page} page
 */
async function stubQuery(page) {
    await page.evaluate(async () => {
        const { characterRepository, CharacterQueryError } = await import('/scripts/character-repository.js');
        window['__stub'] = {
            pageTotal: () => 0,
            rejectSort: null,
            calls: [],
            pageSizes: [],
        };
        characterRepository.query = async (filter = {}, sort, _page, pageSize, _want, { favs } = {}) => {
            const stub = window['__stub'];
            stub.calls.push({ fav: filter.fav, sort: sort?.field, ...(favs ? { favs: { fav: favs.filter.fav, sort: favs.sort?.field } } : {}) });
            stub.pageSizes.push(pageSize);
            if (stub.rejectSort !== null && sort?.field === stub.rejectSort) {
                throw new CharacterQueryError('rejected by test', { status: 400, reason: 'invalid-sort-field' });
            }
            const result = { seq: 0, token: null, rows: [], total: stub.pageTotal(filter) };
            return result;
        };
    });
}

/** @param {import('@playwright/test').Page} page */
function navigatorText(page) {
    return page.locator('.characters-page-pagination .J-paginationjs-nav').innerText();
}

/** @param {import('@playwright/test').Page} page */
async function setSearchTerm(page, term) {
    if (!(await page.locator('.characters-page [id$="-character_search_bar"]').isVisible())) {
        await page.locator('.characters-page [data-action="search"]').click();
    }
    await page.locator('.characters-page [id$="-character_search_bar"]').fill(term);
}

async function requeryPage(page) {
    await page.evaluate(async () => {
        const { charactersPageList } = await import('/scripts/characters-page.js');
        charactersPageList().refreshCurrentPage();
    });
}

/** @param {import('@playwright/test').Page} page */
async function loadList(page) {
    await testSetup.awaitST({ page });
    await awaitAppReady(page);
    await openCharactersPage(page);
    await stubQuery(page);
}

test.describe('characters page pagination total', () => {
    test.beforeEach(async ({ page }) => {
        await loadList(page);
    });

    test.describe('server-paged', () => {
        test('lowers the total when the query total drops', async ({ page }) => {
            await page.evaluate(() => {
                window['__stub'].pageTotal = () => 50;
            });
            await setSearchTerm(page, 'zq');
            await expect.poll(() => navigatorText(page)).toMatch(/\.\. 50$/);

            await page.evaluate(() => { window['__stub'].pageTotal = () => 3; });
            await requeryPage(page);

            await expect.poll(() => navigatorText(page)).toBe('1-3 .. 3');
        });

        test('shows a ~ total, then the exact one', async ({ page }) => {
            await page.evaluate(() => { window['__stub'].pageTotal = () => '~1200'; });
            await setSearchTerm(page, 'zq');

            await expect.poll(() => navigatorText(page)).toMatch(/^1-\d+ \.\. ~1200$/);

            await page.evaluate(() => { window['__stub'].pageTotal = () => 1200; });
            await requeryPage(page);

            await expect.poll(() => navigatorText(page)).toMatch(/^1-\d+ \.\. 1200$/);
        });
    });

});
