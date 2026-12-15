import { test, expect } from './fixtures.js';
import { chatBox, personasPage, testSetup } from './frontent-test-utils.js';

/** @param {import('@playwright/test').Page} page */
const statsTabs = page => page.locator('#tab_strip .tab-strip > [role=tab]').filter({ hasText: 'Usage stats' });
/** @param {import('@playwright/test').Page} page */
const stats = page => page.locator('.page-tab[data-page="usageStats"]');

test.describe('usage stats', () => {
    test('the Personas page and the character panel show the user\'s and the character\'s stats in one tab', async ({ page }) => {
        await testSetup.awaitST({ page });
        await page.setViewportSize({ width: 1400, height: 900 });
        await page.evaluate(async () => {
            // @ts-ignore
            await stTest.context().openCharacterChat('default_Seraphina.png');
        });
        await expect(chatBox(page)).toBeVisible();

        await page.locator('#persona-management-button .drawer-toggle').click();
        await personasPage(page).getByRole('button', { name: 'Usage Stats' }).click();
        await expect(statsTabs(page)).toHaveText('Usage stats');
        await expect(statsTabs(page)).toHaveAttribute('aria-selected', 'true');
        await expect(stats(page).locator('h3')).toHaveText('User Stats');

        await page.locator('.rm_stats_button').evaluate(button => /** @type {HTMLElement} */ (button).click());
        await expect(stats(page).locator('h3')).toHaveText('Character Stats');
        await expect(statsTabs(page)).toHaveCount(1);
    });

    test('a reload shows the stats the tab showed', async ({ page }) => {
        await testSetup.awaitST({ page });
        await page.setViewportSize({ width: 1400, height: 900 });
        await page.evaluate(async () => {
            // @ts-ignore
            await stTest.context().openCharacterChat('default_Seraphina.png');
        });
        await expect(chatBox(page)).toBeVisible();
        await page.locator('.rm_stats_button').evaluate(button => /** @type {HTMLElement} */ (button).click());
        await expect(stats(page).locator('h3')).toHaveText('Character Stats');

        await testSetup.awaitST({ page });
        await expect(statsTabs(page)).toHaveAttribute('aria-selected', 'true');
        await expect(stats(page).locator('h3')).toHaveText('Character Stats');
    });
});
