import { test, expect } from './fixtures.js';
import { testSetup } from './frontent-test-utils.js';

test.use({ freshAccount: true, upstreamFiles: { 'settings.json': JSON.stringify({
    firstRun: false,
    power_user: { reasoning: { prefix: '<custom>', suffix: '</custom>', separator: 'custom separator', auto_parse: true } },
}) } });

test('older custom reasoning settings without a template name survive startup and reload', async ({ page }) => {
    await testSetup.awaitST({ page });
    await expect(page.locator('#reasoning_template_control')).toContainText('[Migrated] Custom');
    await expect(page.locator('#reasoning_prefix')).toHaveValue('<custom>');
    await expect(page.locator('#reasoning_suffix')).toHaveValue('</custom>');
    await expect(page.locator('#reasoning_separator')).toHaveValue('custom separator');
    await expect(page.locator('#reasoning_auto_parse')).toBeChecked();
    await page.reload();
    await expect(page.locator('#reasoning_template_control')).toContainText('[Migrated] Custom');
    await expect(page.locator('#reasoning_prefix')).toHaveValue('<custom>');
    await expect(page.locator('#reasoning_suffix')).toHaveValue('</custom>');
    await expect(page.locator('#reasoning_separator')).toHaveValue('custom separator');
});
