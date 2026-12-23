import { test, expect } from './fixtures.js';
import { testSetup } from './frontent-test-utils.js';

/**
 * Stores a theme of a surface and a text color as a preset, and switches it on.
 * @param {import('@playwright/test').Page} page
 * @param {string} name
 * @param {string} surface
 * @param {string} text
 */
async function useTheme(page, name, surface, text) {
    const answers = await page.evaluate(async ({ name, settings }) => {
        // @ts-ignore
        const headers = stTest.context().getRequestHeaders();
        const act = async (/** @type {string} */ type, /** @type {object} */ payload) =>
            (await fetch('/api/ui/action', { method: 'POST', headers, body: JSON.stringify({ type, payload }) })).json();
        return [
            await act('presets.all.import', { name, settings, overwrite: false }),
            await act('presets.all.switchOn', { name }),
        ];
    }, { name, settings: { 'theme/blur_tint_color': surface, 'theme/main_text_color': text } });
    expect(answers).toMatchObject([{ ok: true }, { ok: true }]);
}

/** @param {import('@playwright/test').Page} page */
const schemes = page => page.evaluate(() => [document.documentElement, document.body].map(each => getComputedStyle(each).colorScheme));

// Browsers differ in which keyword they serialize first.
/** @param {string} scheme */
const both = scheme => Array(2).fill(expect.stringMatching(new RegExp(`^(only ${scheme}|${scheme} only)$`)));

test('the color scheme follows the theme: dark where its surface is darker than its text, light otherwise', async ({ page }) => {
    await testSetup.awaitST({ page });
    await expect.poll(() => schemes(page)).toEqual(both('dark'));

    await useTheme(page, 'E2E paper', 'rgba(250, 248, 240, 1)', 'rgba(30, 30, 30, 1)');
    await expect.poll(() => schemes(page)).toEqual(both('light'));

    await useTheme(page, 'E2E night', 'rgba(10, 10, 10, 1)', 'rgba(200, 200, 200, 1)');
    await expect.poll(() => schemes(page)).toEqual(both('dark'));
});
