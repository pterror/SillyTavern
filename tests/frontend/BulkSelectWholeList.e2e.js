import { test, expect } from './fixtures.js';
import { charactersPage, createCharacters, isFavorite, openCharactersPage, testSetup } from './frontent-test-utils.js';

if (process.env.PLAYWRIGHT_CHROME_PATH) {
    test.use({ launchOptions: { executablePath: process.env.PLAYWRIGHT_CHROME_PATH } });
}

/** @param {string} prefix @param {number} count */
const numbered = (prefix, count) => Array.from({ length: count }, (_, i) => `${prefix} ${String(i).padStart(2, '0')}`);

/**
 * Searches for `prefix`, five to a page, and starts choosing.
 * @param {import('@playwright/test').Page} page
 * @param {string} prefix
 * @param {number} count how many it finds
 */
async function choose(page, prefix, count) {
    await openCharactersPage(page);
    await page.evaluate(async (prefix) => {
        const list = (await import('/scripts/characters-page.js')).charactersPageList();
        list.view.set('page_size', 5);
        list.setView({ text: prefix, sort: { field: 'name', order: 'asc' } });
    }, prefix);
    await expect.poll(() => page.evaluate(async () => (await import('/scripts/characters-page.js')).charactersPageList().pageContext().total)).toBe(count);
    await expect(rows(page)).toHaveCount(Math.min(5, count));
    await charactersPage(page).locator('[id$=-bulkEditButton]').click();
}

/** @param {import('@playwright/test').Page} page */
const rows = page => charactersPage(page).locator('.characters-page-rows .character_select');
/** @param {import('@playwright/test').Page} page */
const chosenRows = page => charactersPage(page).locator('.characters-page-rows .character_select.character_selected');
/** @param {import('@playwright/test').Page} page */
const chosenCount = page => charactersPage(page).locator('[id$=-bulkSelectedCount]');
/** @param {import('@playwright/test').Page} page */
const nextPage = page => charactersPage(page).locator('.characters-page-pagination .J-paginationjs-next').first().click();

test.describe('bulk edit', () => {
    test.beforeEach(({ page }) => testSetup.awaitST({ page }));

    test('select all takes in every page, and deletes them all', async ({ page }) => {
        const characters = await createCharacters(page, numbered('BulkAll', 12));
        await choose(page, 'BulkAll', 12);

        await charactersPage(page).locator('[id$=-bulkSelectAllButton]').click();
        await expect(chosenCount(page)).toHaveText('~12');
        await expect(chosenRows(page)).toHaveCount(5);
        await nextPage(page);
        await expect(rows(page).first()).toHaveAttribute('data-list-position', '5');
        await expect(chosenRows(page)).toHaveCount(5);

        await charactersPage(page).locator('[id$=-bulkDeleteButton]').click();
        await expect(rows(page)).toHaveCount(0);
        expect(await page.evaluate(async (ids) => {
            const headers = window['stTest'].context().getRequestHeaders();
            const response = await fetch('/api/characters/exists', { method: 'POST', headers, body: JSON.stringify({ ids }) });
            return Object.values(await response.json()).filter(Boolean).length;
        }, characters)).toBe(0);
    });

    test('favorites a shift-click range across pages', async ({ page }) => {
        const characters = await createCharacters(page, numbered('BulkRange', 12));
        await choose(page, 'BulkRange', 12);

        await rows(page).nth(1).click();
        for (const first of ['5', '10']) {
            await nextPage(page);
            await expect(rows(page).first()).toHaveAttribute('data-list-position', first);
        }
        await rows(page).first().click({ modifiers: ['Shift'] });
        await expect(chosenCount(page)).toHaveText('~10');
        await page.getByRole('button', { name: 'Actions for selected characters', exact: true }).click();
        await page.getByRole('menuitem', { name: 'Favorite', exact: true }).click();

        await expect.poll(() => Promise.all(characters.map(character => isFavorite(page, character))))
            .toEqual(characters.map((_, i) => i >= 1 && i <= 10));
    });

    test('clears the selection on another search', async ({ page }) => {
        await createCharacters(page, numbered('BulkClear', 6));
        await choose(page, 'BulkClear', 6);

        await charactersPage(page).locator('[id$=-bulkSelectAllButton]').click();
        await expect(chosenCount(page)).toHaveText('~6');
        const search = charactersPage(page).locator('[id$="-character_search_bar"]');
        if (!(await search.isVisible())) await charactersPage(page).locator('[data-action="search"]').click();
        await search.fill('BulkClear 0');
        await expect(chosenCount(page)).toHaveText('0');
        await expect(chosenRows(page)).toHaveCount(0);
    });
});
