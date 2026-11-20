import { test, expect } from './fixtures.js';
import { testSetup } from './frontent-test-utils.js';

async function setup(page) {
    await testSetup.awaitST({ page });
    await page.locator('#leftNavDrawerIcon').click();
    await page.evaluate(() => window['$']('#main_api').val('openai').trigger('change'));
    await expect(page.locator('#completion_prompt_manager_list')).toBeVisible();
}
const manager = async page => page.evaluate(async () => {
    const { promptManager } = await import('/scripts/chat-completion-settings.js');
    return promptManager.serviceSettings.prompts;
});
async function editText(page, text) {
    const box = page.locator('#completion_prompt_manager_popup_entry_form_prompt');
    await box.getByRole('button', { name: 'Edit', exact: true }).click();
    await box.locator('.cm-content').fill(text);
    await box.getByRole('button', { name: 'Confirm', exact: true }).click();
}

test('new prompt fields and trigger choices persist through composed controls', async ({ page }) => {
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
        const answer = await (await fetch('/api/settings/get', { method: 'POST', headers, body: '{}' })).json();
        return JSON.parse(answer.settings).oai_settings.prompts.find(prompt => prompt.name === 'Solid prompt');
    })).toMatchObject({ content: 'Solid prompt {{user}}', role: 'user', injection_position: 1, injection_depth: 7, injection_order: 40, injection_trigger: ['quiet'] });
});

test('reset and text edits remain drafts until Save; cancellation leaves the prompt intact', async ({ page }) => {
    await setup(page);
    const before = (await manager(page)).find(prompt => prompt.identifier === 'main');
    await page.locator('#completion_prompt_manager_list li[data-pm-identifier="main"] .prompt-manager-edit-action').click();
    const dialog = page.getByRole('dialog', { name: 'Edit Prompt', exact: true });
    await editText(page, 'Unsaved edit');
    await dialog.getByRole('button', { name: 'Reset', exact: true }).click();
    await expect.poll(async () => (await manager(page)).find(prompt => prompt.identifier === 'main')).toEqual(before);
    await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
    expect((await manager(page)).find(prompt => prompt.identifier === 'main')).toEqual(before);
});

test('a late inspection answer cannot replace a newer prompt editor', async ({ page }) => {
    await setup(page);
    await page.evaluate(async () => {
        const { promptManager: pm } = await import('/scripts/chat-completion-settings.js');
        await pm.refreshPreview();
        const generate = pm.tryGenerate;
        pm.sentMessages.set('chatHistory', [{ role: 'user', content: '<img src=x>', tokens: 3 }]);
        pm.tryGenerate = () => new Promise(resolve => { window['__releasePromptInspect'] = () => { pm.tryGenerate = generate; resolve(); }; });
        const target = document.querySelector('#completion_prompt_manager_list li[data-pm-identifier="chatHistory"]');
        void pm.handleInspect({ target });
        pm.handleNewPrompt();
    });
    await expect(page.getByRole('dialog', { name: 'Edit Prompt', exact: true })).toBeVisible();
    await page.evaluate(() => window['__releasePromptInspect']());
    await expect(page.locator('#completion_prompt_manager_popup_inspect')).toHaveCount(0);
    await expect(page.getByRole('dialog', { name: 'Edit Prompt', exact: true })).toBeVisible();
});
