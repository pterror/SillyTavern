import { test, expect } from './fixtures.js';
import { testSetup } from './frontent-test-utils.js';

/**
 * @param {import('@playwright/test').Page} page
 * @param {string} id
 * @param {string} value
 */
async function type(page, id, value) {
    await page.evaluate(([id, value]) => window['$'](`#${id}`).val(value).trigger('input'), [id, value]);
}

async function openDrawer(page) {
    await page.locator('#advanced-formatting-button .drawer-toggle').click();
    await expect(page.locator('#AdvancedFormatting')).toBeVisible();
}

test.describe('the Formatting drawer\'s standing-in sequences', () => {
    test.beforeEach(testSetup.awaitST);

    test('show the sequence they stand in for until set, and keep a value set', async ({ page }) => {
        await openDrawer(page);
        await expect(page.locator('#instruct_system_same_as_user')).toHaveCount(0);
        await expect(page.locator('#instruct_last_output_sequence_empty')).toHaveCount(0);

        await type(page, 'instruct_input_sequence', '<user>');
        await type(page, 'instruct_output_sequence', '<bot>');
        await type(page, 'instruct_last_output_sequence', '<last>');
        // eslint-disable-next-line playwright/no-wait-for-timeout
        await page.waitForTimeout(1500);
        await page.reload();
        await testSetup.awaitST({ page });
        await openDrawer(page);

        await expect(page.locator('#instruct_system_sequence')).toHaveValue('<user>');
        await expect(page.locator('#instruct_first_input_sequence')).toHaveValue('<user>');
        await expect(page.locator('#instruct_first_output_sequence')).toHaveValue('<bot>');
        await expect(page.locator('#instruct_last_system_sequence')).toHaveValue('<bot>');
        await expect(page.locator('#instruct_last_output_sequence')).toHaveValue('<last>');
    });
});
