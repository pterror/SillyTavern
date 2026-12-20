import { test, expect } from './fixtures.js';
import { testSetup, saveSettingsKeys } from './frontent-test-utils.js';

async function setup(page) {
    await testSetup.awaitST({ page });
    await page.locator('#leftNavDrawerIcon').click();
    await saveSettingsKeys(page, { main_api: 'openai' });
    await expect(page.locator('body')).toHaveClass(/chat-completion-selected/);
    await expect(page.locator('#completion_prompt_manager_list')).toBeVisible();
}
async function editText(page, text) {
    const box = page.locator('#completion_prompt_manager_popup_entry_form_prompt');
    await box.getByRole('button', { name: 'Edit', exact: true }).click();
    await box.locator('.cm-content').fill(text);
    await box.getByRole('button', { name: 'Confirm', exact: true }).click();
}

test('promptManager.handleNewPrompt: saves role, injection position, depth, order and trigger', async ({ page }) => {
    await setup(page);
    await page.evaluate(async () => (await import('/scripts/chat-completion-settings.js')).promptManager.handleNewPrompt());
    const dialog = page.getByRole('dialog', { name: 'Edit Prompt', exact: true });
    await dialog.getByLabel('Name', { exact: true }).fill('Solid prompt');
    await dialog.getByRole('combobox', { name: 'Role', exact: true }).click();
    await page.getByRole('option', { name: 'User', exact: true }).click();
    await dialog.getByRole('combobox', { name: 'Position', exact: true }).click();
    await page.getByRole('option', { name: 'In-chat', exact: true }).click();
    await dialog.getByLabel('Depth', { exact: true }).fill('7');
    await dialog.getByLabel('Order', { exact: true }).fill('40');
    await dialog.getByLabel('Quiet', { exact: true }).check();
    await editText(page, 'Solid prompt {{user}}');
    await expect(dialog.locator('select, textarea')).toHaveCount(0);
    await dialog.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(dialog).toHaveCount(0);
    await expect.poll(() => page.evaluate(async () => {
        const headers = window['stTest'].context().getRequestHeaders();
        const settingsReply = await (await fetch('/api/settings/get', { method: 'POST', headers, body: '{}' })).json();
        return JSON.parse(settingsReply.settings).oai_settings.prompts.find(prompt => prompt.name === 'Solid prompt');
    })).toMatchObject({ content: 'Solid prompt {{user}}', role: 'user', injection_position: 'absolute', injection_depth: 7, injection_order: 40, injection_trigger: ['quiet'] });
});

test('promptManager.handleInspect: ignores a late response after another editor opened', async ({ page }) => {
    await setup(page);
    await page.evaluate(async () => {
        const { promptManager: pm } = await import('/scripts/chat-completion-settings.js');
        await pm.refreshPreview();
        const generate = pm.tryGenerate;
        pm.sentMessages.set('chat_history', [{ role: 'user', content: '<img src=x>', tokens: 3 }]);
        pm.tryGenerate = () => new Promise(resolve => { window['__releasePromptInspect'] = () => { pm.tryGenerate = generate; resolve(); }; });
        const target = document.querySelector('#completion_prompt_manager_list li[data-pm-identifier="chat_history"]');
        void pm.handleInspect({ target });
        pm.handleNewPrompt();
    });
    await expect(page.getByRole('dialog', { name: 'Edit Prompt', exact: true })).toBeVisible();
    await page.evaluate(() => window['__releasePromptInspect']());
    await expect(page.locator('#completion_prompt_manager_popup_inspect')).toHaveCount(0);
    await expect(page.getByRole('dialog', { name: 'Edit Prompt', exact: true })).toBeVisible();
});
