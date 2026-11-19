import { test, expect } from './fixtures.js';
import { testSetup } from './frontent-test-utils.js';

test('importing an old instruct template can save its embedded system prompt through the Solid manager', async ({ page }) => {
    await testSetup.awaitST({ page });
    const name = `Legacy-${Date.now()}`;
    await page.evaluate(async name => {
        const { getPresetManager } = await import('/scripts/preset-manager.js');
        window['promptMigration'] = getPresetManager('instruct').savePreset(name, {
            name, input_sequence: 'User:', output_sequence: 'Assistant:', system_prompt: 'An imported system prompt',
        });
    }, name);
    await page.getByRole('button', { name: 'Yes', exact: true }).click();
    await page.evaluate(() => window['promptMigration']);
    await expect(page.locator('#sysprompt_control')).toContainText(`[Migrated] ${name}`);
    await expect(page.locator('#sysprompt_content')).toHaveValue('An imported system prompt');
    await page.reload();
    await expect(page.locator('#sysprompt_content')).toHaveValue('An imported system prompt');
    await expect(page.locator('#sysprompt_control')).toContainText(`[Migrated] ${name}`);
});
