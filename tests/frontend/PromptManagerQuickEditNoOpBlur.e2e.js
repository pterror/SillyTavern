import { test, expect } from './fixtures.js';
import { testSetup } from './frontent-test-utils.js';

async function setup(page) {
    await testSetup.awaitST({ page });
    await page.locator('#leftNavDrawerIcon').click();
    await page.evaluate(() => window['$']('#main_api').val('openai').trigger('change'));
    await page.evaluate(async () => (await import('/script.js')).saveSettings('main_api'));
    await page.locator('.inline-drawer-toggle', { hasText: 'Quick Prompts Edit' }).first().click();
    await expect(page.locator('#main_prompt_quick_edit_textarea + .text_box')).toBeVisible();
    return page.locator('#main_prompt_quick_edit_textarea');
}
async function openEditor(page, id) {
    await page.locator(`#completion_prompt_manager_list li[data-pm-identifier="${id}"] .prompt-manager-edit-action`).click();
    const box = page.locator('#completion_prompt_manager_popup_entry_form_prompt');
    await expect(box).toBeVisible();
    return box;
}
async function draft(box, text) {
    await box.getByRole('button', { name: 'Edit', exact: true }).click();
    await box.locator('.cm-content').fill(text);
    await box.getByRole('button', { name: 'Confirm', exact: true }).click();
}
async function blur(area, value) {
    await area.evaluate((element, value) => {
        if (value !== null) element.value = value;
        element.dispatchEvent(new FocusEvent('blur'));
    }, value ?? null);
}
const editorContent = page => page.evaluate(async () => (await import('/scripts/chat-completion-settings.js')).promptManager.editSession.surface.read().content);

test('a no-op quick-edit blur neither saves nor changes an open draft', async ({ page }) => {
    const area = await setup(page);
    const before = await area.inputValue();
    const box = await openEditor(page, 'main');
    await draft(box, `${before} unsaved draft`);
    const saves = [];
    page.on('request', request => {
        if (request.method() === 'POST' && /\/api\/settings\/save(-partial)?$/.test(request.url())) saves.push(request.url());
    });
    await blur(area);
    // A no-op must stay quiet through the settings-save debounce.
    // eslint-disable-next-line playwright/no-wait-for-timeout
    await page.waitForTimeout(1500);
    expect(saves).toEqual([]);
    await expect(area).toHaveValue(before);
    await expect.poll(() => editorContent(page)).toBe(`${before} unsaved draft`);
});

test('changed quick-edit content persists and updates a pristine editor on the same prompt', async ({ page }) => {
    const area = await setup(page);
    const before = await area.inputValue();
    await openEditor(page, 'main');
    const value = `${before} quick edit`;
    await blur(area, value);
    await expect.poll(() => editorContent(page)).toBe(value);
    await expect.poll(() => page.evaluate(async () => {
        const headers = window['stTest'].context().getRequestHeaders();
        const answer = await (await fetch('/api/settings/get', { method: 'POST', headers, body: '{}' })).json();
        return JSON.parse(answer.settings).oai_settings.prompts.find(prompt => prompt.identifier === 'main').content;
    })).toBe(value);
});

test('quick edits leave another prompt editor alone', async ({ page }) => {
    const area = await setup(page);
    const box = await openEditor(page, 'jailbreak');
    const original = await box.locator('.text_box_view').textContent();
    await blur(area, `${await area.inputValue()} changed`);
    await expect(box.locator('.text_box_view')).toHaveText(original);
});

test('quick edits preserve an unsaved editor draft on the same prompt', async ({ page }) => {
    const area = await setup(page);
    const before = await area.inputValue();
    const box = await openEditor(page, 'main');
    await draft(box, `${before} draft`);
    await blur(area, `${before} changed`);
    await expect.poll(() => editorContent(page)).toBe(`${before} draft`);
});
