import { test, expect } from './fixtures.js';
import { testSetup, useTheme } from './frontent-test-utils.js';

/** @param {import('@playwright/test').Page} page */
const schemes = page => page.evaluate(() => [document.documentElement, document.body].map(each => getComputedStyle(each).colorScheme));

// Browsers differ in which keyword they serialize first.
/** @param {string} scheme */
const both = scheme => Array(2).fill(expect.stringMatching(new RegExp(`^(only ${scheme}|${scheme} only)$`)));

test('the color scheme follows the theme: dark where its surface is darker than its text, light otherwise', async ({ page }) => {
    await testSetup.awaitST({ page });
    await expect.poll(() => schemes(page)).toEqual(both('dark'));

    await useTheme(page, 'E2E paper', { 'theme/blur_tint_color': 'rgba(250, 248, 240, 1)', 'theme/main_text_color': 'rgba(30, 30, 30, 1)' });
    await expect.poll(() => schemes(page)).toEqual(both('light'));

    await useTheme(page, 'E2E night in color()', { 'theme/blur_tint_color': 'color(display-p3 0.05 0.05 0.08)', 'theme/main_text_color': 'lab(80 0 4)' });
    await expect.poll(() => schemes(page)).toEqual(both('dark'));

    await useTheme(page, 'E2E paper in lab()', { 'theme/blur_tint_color': 'lab(97 0 4)', 'theme/main_text_color': 'color(srgb 0.1 0.1 0.1)' });
    await expect.poll(() => schemes(page)).toEqual(both('light'));

    // The old color picker reads few forms; what it can't read must stay as stored.
    for (const color of ['rgb(10% 20% 30% / 0.125)', 'color(display-p3 0.9 0.2 0.1 / 0.07)', 'hsl(200 50% 40% / 0.3)', 'tomato', '#12345678', 'rgba(1,2,3,0.555)', 'no color']) {
        await useTheme(page, `E2E ${color}`, { 'theme/blur_tint_color': color, 'theme/main_text_color': color });
        const stored = () => page.evaluate(async () => {
            const { settings } = (await import('/scripts/new-ui-page.js')).newUi();
            return [settings.value('power_user.blur_tint_color'), settings.value('power_user.main_text_color')];
        });
        await expect.poll(stored).toEqual([color, color]);
        await page.waitForTimeout(300);
        expect(await stored()).toEqual([color, color]);
    }

    await useTheme(page, 'E2E night', { 'theme/blur_tint_color': 'rgba(10, 10, 10, 1)', 'theme/main_text_color': 'rgba(200, 200, 200, 1)' });
    await expect.poll(() => schemes(page)).toEqual(both('dark'));
});
