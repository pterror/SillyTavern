import { test, expect } from './fixtures.js';
import { testSetup } from './frontent-test-utils.js';

async function settings(page) {
    return page.evaluate(async () => {
        const { getRequestHeaders } = await import('/scripts/request-headers.js');
        const body = await (await fetch('/api/settings/get', { method: 'POST', headers: getRequestHeaders(), body: '{}' })).json();
        return JSON.parse(body.settings);
    });
}

async function open(page) {
    await testSetup.awaitST({ page });
    await page.evaluate(() => {
        $('#main_api').val('textgenerationwebui').trigger('change');
        $('#advancedModeEnabled').prop('checked', true).trigger('input');
    });
    await page.locator('#advanced-formatting-button .drawer-toggle').click();
    return page.locator('#sysprompt_presets .st-presets');
}

test('system prompt management persists content and extension data without a native selector', async ({ page, context }) => {
    const panel = await open(page);
    await expect(page.locator('#sysprompt_select, select[data-preset-manager-for=sysprompt]')).toHaveCount(0);
    const name = `System-${Date.now()}`;
    await page.evaluate(async name => {
        const { getPresetManager } = await import('/scripts/preset-manager.js');
        await getPresetManager('sysprompt').savePreset(name, {
            name: 'a file name must not override the catalog name', content: 'Prompt content', post_history: 'After history',
            extensions: { example: { retained: true } },
        });
    }, name);
    await expect(panel.getByRole('combobox')).toContainText(name);
    await expect(page.locator('#sysprompt_content')).toHaveValue('Prompt content');
    await expect(page.locator('#sysprompt_post_history')).toHaveValue('After history');
    await expect.poll(async () => (await settings(page)).power_user.sysprompt.enabled).toBe(true);
    await page.evaluate(() => $('#sysprompt_enabled').prop('checked', false).trigger('input'));
    await expect.poll(async () => (await settings(page)).power_user.sysprompt.enabled).toBe(false);
    await page.evaluate(async name => {
        const { getPresetManager } = await import('/scripts/preset-manager.js');
        await getPresetManager('sysprompt').selectPreset(name);
    }, name);
    await expect(page.locator('#sysprompt_enabled')).toBeChecked();
    await expect.poll(async () => (await settings(page)).power_user.sysprompt.enabled).toBe(true);

    const other = await context.newPage();
    await other.goto(page.url());
    await testSetup.awaitST({ page: other });
    const editor = page.locator('#sysprompt_content + .text_box');
    await editor.locator('.fa-pencil').click();
    await editor.locator('.cm-content').fill('Updated content');
    await editor.locator('.fa-check').click();
    await expect.poll(async () => (await settings(page)).power_user.sysprompt.content).toBe('Updated content');
    await panel.getByRole('button', { name: 'Update current preset', exact: true }).click();
    await expect(panel).toHaveAttribute('aria-busy', 'false');
    await expect(other.locator('#sysprompt_content')).toHaveValue('Updated content');

    const renamed = `${name}-renamed`;
    await page.evaluate(async renamed => {
        const { getPresetManager } = await import('/scripts/preset-manager.js');
        await getPresetManager('sysprompt').renamePreset(renamed);
        await getPresetManager('sysprompt').reorderPresets();
    }, renamed);
    const order = panel.getByRole('group', { name: 'Reorder presets', exact: true });
    await expect(order).toBeVisible();
    await order.getByRole('button', { name: 'Apply', exact: true }).click();
    await expect(other.locator('#sysprompt_control')).toContainText(renamed);
    const saved = await page.evaluate(async renamed => {
        const { getPresetManager } = await import('/scripts/preset-manager.js');
        return getPresetManager('sysprompt').getCompletionPresetByName(renamed);
    }, renamed);
    expect(saved.name).toBe(renamed);
    expect(saved.extensions).toEqual({ example: { retained: true } });
    expect(saved.content).toBe('Updated content');
    await page.reload();
    await expect(page.locator('#sysprompt_control')).toContainText(renamed);
    await expect(page.locator('#sysprompt_content')).toHaveValue('Updated content');
    await page.evaluate(async renamed => {
        const { getPresetManager } = await import('/scripts/preset-manager.js');
        await getPresetManager('sysprompt').deletePreset(renamed);
    }, renamed);
    await expect(page.locator('#sysprompt_control')).not.toContainText(renamed);
    await other.close();
});


test('a refused system prompt save leaves the applied prompt intact', async ({ page }) => {
    const panel = await open(page);
    const before = await panel.getByRole('combobox').textContent();
    await page.route('**/api/ui/action', async route => {
        if (route.request().postDataJSON().type === 'presets.save') {
            await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: false, error: 'Save refused', views: [] }) });
        } else await route.continue();
    });
    await panel.getByRole('button', { name: 'Update current preset', exact: true }).click();
    await expect(panel.getByRole('alert')).toHaveText('Save refused');
    await expect(panel.getByRole('combobox')).toHaveText(before);
});
