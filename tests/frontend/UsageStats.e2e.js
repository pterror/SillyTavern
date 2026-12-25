import { test, expect } from './fixtures.js';
import { personasPage, seraphina, testSetup, windowTabs } from './frontent-test-utils.js';

/** @param {import('@playwright/test').Page} page */
const statsTabs = page => windowTabs(page).filter({ hasText: 'Usage stats' });
/** @param {import('@playwright/test').Page} page */
const stats = page => page.locator('.page-tab[data-page="usageStats"]');

test('usageStats page: the personas\' and a character\'s stats share one tab, which stays after a reload', async ({ page }) => {
    await testSetup.awaitST({ page });
    await page.setViewportSize({ width: 1400, height: 900 });
    await page.locator('#rail [data-command="page.open.personas"]').click();
    await personasPage(page).getByRole('button', { name: 'Usage Stats' }).click();
    await expect(statsTabs(page)).toHaveText('Usage stats');
    await expect(statsTabs(page)).toHaveAttribute('aria-selected', 'true');
    await expect(stats(page).getByRole('heading')).toHaveText('User Stats');

    await page.evaluate(async character => (await import('/scripts/new-ui-page.js')).newUi().characterEditor.open(character), await seraphina(page));
    await page.locator('.page-tab[data-page="character"]:not([hidden])').getByRole('button', { name: 'Usage stats', exact: true }).click();
    await expect(stats(page).getByRole('heading')).toHaveText('Character Stats');
    await expect(statsTabs(page)).toHaveCount(1);

    await testSetup.awaitST({ page });
    await expect(statsTabs(page)).toHaveAttribute('aria-selected', 'true');
    await expect(stats(page).getByRole('heading')).toHaveText('Character Stats');
});
