import { test, expect } from './fixtures.js';
import { testSetup } from './frontent-test-utils.js';

/**
 * Opens palette entry `label` ("<page>: Open in a new tab") and returns the page tab it shows.
 * @param {import('@playwright/test').Page} page
 * @param {string} label
 */
async function openInNewTab(page, label) {
    await page.getByRole('navigation', { name: 'Pages' }).getByRole('button', { name: 'Command palette' }).click();
    const palette = page.locator('.commandPalette');
    await expect(palette).toBeVisible();
    await page.keyboard.type(label);
    await palette.getByRole('option', { name: `${label}: Open in a new tab` }).first().click();
    const body = page.locator('.page-tab:not([hidden])');
    await expect(body).toHaveCount(1);
    return body;
}

/** @param {import('@playwright/test').Page} page */
const tablistTop = page => page.locator('#tab_strip [role=tablist]').first().evaluate(list => list.getBoundingClientRect().top);

test.describe('page tabs', () => {
    test.beforeEach(async ({ page }) => {
        await page.setViewportSize({ width: 1400, height: 360 });
        await testSetup.awaitST({ page });
    });

    for (const label of ['Connection', 'Presets', 'Tags', 'Backgrounds']) {
        test(`${label}: wheeling past the page's end scrolls only .page-tab; the tab strip stays and the page keeps its place`, async ({ page }) => {
            const top = await tablistTop(page);
            const body = await openInNewTab(page, label);
            await page.waitForTimeout(500);
            await body.hover();
            for (let i = 0; i < 4; i++) {
                await page.mouse.wheel(0, 1500);
                await page.waitForTimeout(150);
            }
            expect(await page.locator('#sheld').evaluate(sheld => sheld.scrollTop)).toBe(0);
            expect(await tablistTop(page)).toBe(top);
            const end = await body.evaluate(tab => tab.scrollHeight - tab.clientHeight);
            expect(await body.evaluate(tab => tab.scrollTop)).toBe(end);

            const id = await body.getAttribute('data-tab');
            await page.locator('#tab_strip [role=tab]').first().click();
            await expect(page.locator(`.page-tab[data-tab="${id}"]`)).toBeHidden();
            await page.locator('#tab_strip [role=tab]').filter({ hasText: label }).first().click();
            const shown = page.locator(`.page-tab[data-tab="${id}"]`);
            await expect(shown).toBeVisible();
            expect(Math.abs(await shown.evaluate(tab => tab.scrollTop) - end)).toBeLessThanOrEqual(8);
            expect(await page.locator('#sheld').evaluate(sheld => sheld.scrollTop)).toBe(0);
        });
    }
});
