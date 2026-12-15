import { test, expect } from './fixtures.js';
import { testSetup } from './frontent-test-utils.js';

test.describe('the Formatting drawer under Chat Completion', () => {
    test.beforeEach(testSetup.awaitST);

    test('shows the settings Chat Completion uses, and grays out those it ignores', async ({ page }) => {
        await page.locator('#API-status-top').click();
        await page.locator('#main_api').selectOption('openai');
        await page.locator('#API-status-top').click();
        const button = page.locator('#advanced-formatting-button');
        await expect(button).toBeVisible();
        await button.locator('.drawer-toggle').click();
        const drawer = page.locator('#AdvancedFormatting');
        await expect(drawer.locator('#advanced-formatting-cc-notice')).toBeVisible();
        const grayed = (/** @type {string} */ selector) => drawer.locator(selector).evaluate(element => element.closest('[data-cc-null]') !== null);
        for (const used of ['#start_reply_with', '#custom_stopping_strings', '#reasoning_auto_parse', '#markdown_escape_strings']) {
            await expect(drawer.locator(used).locator('xpath=..')).toBeVisible();
            expect(await grayed(used), used).toBe(false);
        }
        for (const ignored of ['#context_story_string_position', '#instruct_input_sequence', '#reasoning_add_to_prompts', '#always-force-name2-checkbox']) {
            expect(await grayed(ignored), ignored).toBe(true);
        }
    });
});
