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

    await useTheme(page, 'E2E night', { 'theme/blur_tint_color': 'rgba(10, 10, 10, 1)', 'theme/main_text_color': 'rgba(200, 200, 200, 1)' });
    await expect.poll(() => schemes(page)).toEqual(both('dark'));
});
