import { test, expect } from './fixtures.js';
import { testSetup } from './frontent-test-utils.js';

async function stored(page) {
    return page.evaluate(async () => {
        const { getRequestHeaders } = await import('/scripts/request-headers.js');
        const response = await fetch('/api/settings/get', { method: 'POST', headers: getRequestHeaders(), body: '{}' });
        return JSON.parse((await response.json()).settings).power_user.reasoning;
    });
}

test.beforeEach(async ({ page }) => {
    await testSetup.awaitST({ page });
    await page.evaluate(() => {
        $('#main_api').val('textgenerationwebui').trigger('change');
        $('#advancedModeEnabled').prop('checked', true).trigger('input');
    });
    await page.locator('#advanced-formatting-button .drawer-toggle').click();
    await page.locator('summary[data-i18n="Reasoning Formatting"]').click();
    await expect(page.locator('#reasoning_select, select[data-preset-manager-for]')).toHaveCount(0);
});

test('reasoning template edits, restore, update, rename and ordering persist and reach another tab', async ({ page, context }) => {
    const name = `Reasoning-${Date.now()}`;
    const panel = page.locator('#reasoning_template_presets .st-presets');
    await page.locator('#reasoning_auto_parse').setChecked(true);
    await page.locator('#reasoning_auto_expand').setChecked(true);
    await expect.poll(async () => (await stored(page))?.auto_parse).toBe(true);
    await panel.locator('input[type=file]').setInputFiles({ name: `${name}.json`, mimeType: 'application/json', buffer: Buffer.from(JSON.stringify({
        name, prefix: '<reason>', suffix: '</reason>', separator: '\n\n', auto_parse: false, auto_expand: false,
        extensions: { example: true }, custom_metadata: 7,
    })) });
    await expect(panel.getByRole('combobox')).toContainText(name);
    await expect(page.locator('#reasoning_prefix')).toHaveValue('<reason>');
    await expect(page.locator('#reasoning_suffix')).toHaveValue('</reason>');
    await expect(page.locator('#reasoning_separator')).toHaveValue('\n\n');
    await expect(page.locator('#reasoning_auto_parse')).toBeChecked();
    await expect(page.locator('#reasoning_auto_expand')).toBeChecked();
    const other = await context.newPage();
    await testSetup.awaitST({ page: other });
    await other.locator('#advanced-formatting-button .drawer-toggle').click();
    await other.locator('#reasoning_template_presets').evaluate(element => { element.closest('details').open = true; });
    await other.locator('#reasoning_prefix + .text_box .fa-pencil').click();
    const echoedSaves = [];
    other.on('request', request => {
        if (request.method() === 'POST' && new URL(request.url()).pathname.startsWith('/api/settings/save')) echoedSaves.push(request.postData());
    });
    const editor = page.locator('#reasoning_prefix + .text_box');
    await editor.locator('.fa-pencil').click();
    await editor.locator('.cm-content').fill('<edited>');
    await editor.locator('.fa-check').click();
    await expect.poll(async () => (await stored(page)).prefix).toBe('<edited>');
    await expect(other.locator('#reasoning_prefix')).toHaveValue('<edited>');
    await expect(other.locator('#reasoning_prefix + .text_box .cm-content')).toHaveText('<edited>');
    await panel.getByRole('button', { name: 'Restore current preset', exact: true }).click();
    await page.locator('dialog').getByRole('button', { name: 'OK', exact: true }).click();
    await expect(page.locator('#reasoning_prefix')).toHaveValue('<reason>');
    await expect(other.locator('#reasoning_prefix')).toHaveValue('<reason>');
    await panel.getByRole('button', { name: 'Update current preset', exact: true }).click();
    await expect(panel).toHaveAttribute('aria-busy', 'false');
    const renamed = `${name}-renamed`;
    await panel.getByRole('button', { name: 'Rename current preset', exact: true }).click();
    await page.locator('dialog input').fill(renamed);
    await page.locator('dialog').getByRole('button', { name: 'OK', exact: true }).click();
    await page.evaluate(async () => {
        const { getPresetManager } = await import('/scripts/preset-manager.js');
        await getPresetManager('reasoning').reorderPresets();
    });
    await panel.getByRole('group', { name: 'Reorder presets', exact: true }).getByRole('button', { name: 'Apply', exact: true }).click();
    const saved = await page.evaluate(async renamed => {
        const { getPresetManager } = await import('/scripts/preset-manager.js');
        return getPresetManager('reasoning').getCompletionPresetByName(renamed);
    }, renamed);
    expect(saved.extensions).toEqual({ example: true });
    expect(saved.custom_metadata).toBe(7);
    expect(saved).not.toHaveProperty('auto_parse');
    expect(saved).not.toHaveProperty('auto_expand');
    await expect(other.locator('#reasoning_template_control')).toContainText(renamed);
    await page.reload();
    await expect(page.locator('#reasoning_template_control')).toContainText(renamed);
    await expect(page.locator('#reasoning_prefix')).toHaveValue('<reason>');
    await page.evaluate(async renamed => {
        const { getPresetManager } = await import('/scripts/preset-manager.js');
        await getPresetManager('reasoning').deletePreset(renamed);
    }, renamed);
    await expect(page.locator('#reasoning_template_control')).not.toContainText(renamed);
    await expect(other.locator('#reasoning_template_control')).not.toContainText(renamed);
    expect(echoedSaves).toEqual([]);
    await other.close();
});

test('slash selection finishes applying reasoning before the next command runs', async ({ page }) => {
    const name = `SlashReasoning-${Date.now()}`;
    const result = await page.evaluate(async name => {
        const { getPresetManager } = await import('/scripts/preset-manager.js');
        const { executeSlashCommandsWithOptions } = await import('/scripts/slash-commands.js');
        const { power_user } = await import('/scripts/power-user.js');
        await getPresetManager('reasoning').savePreset(name, { name, prefix: '<slash>', suffix: '</slash>', separator: ' ' }, { skipUpdate: true });
        const result = await executeSlashCommandsWithOptions(`/reasoning-template quiet=true ${name}`);
        return { pipe: result.pipe, name: power_user.reasoning.name, prefix: power_user.reasoning.prefix };
    }, name);
    expect(result).toEqual({ pipe: name, name, prefix: '<slash>' });
    await expect(page.locator('#reasoning_prefix')).toHaveValue('<slash>');
});

test('a refused reasoning save leaves the selected template intact', async ({ page }) => {
    const panel = page.locator('#reasoning_template_presets .st-presets');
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
