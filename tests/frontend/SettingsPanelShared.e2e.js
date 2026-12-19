import { test, expect } from './fixtures.js';
import { testSetup } from './frontent-test-utils.js';

/**
 * @param {import('@playwright/test').Page} page
 */
async function stored(page) {
    return page.evaluate(async () => {
        // @ts-ignore
        const headers = stTest.context().getRequestHeaders();
        const { settings } = await (await fetch('/api/settings/get', { method: 'POST', headers, body: '{}' })).json();
        return JSON.parse(settings);
    });
}

/**
 * @param {import('@playwright/test').Page} page
 * @param {Record<string, unknown>} keys
 */
async function savePartial(page, keys) {
    await page.evaluate(async (keys) => {
        // @ts-ignore
        const headers = stTest.context().getRequestHeaders();
        const response = await fetch('/api/settings/save-partial', { method: 'POST', headers, body: JSON.stringify({ keys }) });
        if (!response.ok) throw new Error(`save-partial: ${response.status}`);
    }, keys);
}

/**
 * @param {import('@playwright/test').Page} page
 * @param {string} selector
 * @param {string} value
 */
async function edit(page, selector, value) {
    await page.evaluate(({ selector, value }) => {
        const input = /** @type {HTMLInputElement} */ (document.querySelector(selector));
        input.value = value;
        input.dispatchEvent(new Event('change', { bubbles: true }));
    }, { selector, value });
}

/** @param {import('@playwright/test').Page} page */
const pageLengths = page => page.evaluate(async () => {
    const params = await import('/scripts/generation-params.js');
    return { amountGen: params.amount_gen, maxContext: params.max_context };
});

test.describe('shared settings panel fields', () => {
    test.beforeEach(testSetup.awaitST);

    test('#amount_gen_counter: saves amount_gen and updates generation-params', async ({ page }) => {
        await savePartial(page, { main_api: 'textgenerationwebui', 'textgenerationwebui_settings.type': 'llamacpp' });
        await expect(page.locator('#amount_gen_counter')).toBeAttached();
        await edit(page, '#amount_gen_counter', '333');
        await expect.poll(async () => (await stored(page)).amount_gen).toBe(333);
        await expect.poll(async () => (await pageLengths(page)).amountGen).toBe(333);
    });

});
