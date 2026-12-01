import { test, expect } from './fixtures.js';
import { testSetup } from './frontent-test-utils.js';

async function storyTexts(page) {
    return page.evaluate(async () => (await import('/scripts/power-user.js')).power_user.context.prompts.map(prompt => prompt.content));
}

async function stored(page) {
    return page.evaluate(async () => {
        const { getRequestHeaders } = await import('/scripts/request-headers.js');
        const response = await fetch('/api/settings/get', { method: 'POST', headers: getRequestHeaders(), body: '{}' });
        return JSON.parse((await response.json()).settings);
    });
}

test.beforeEach(async ({ page }) => {
    await testSetup.awaitST({ page });
    await page.evaluate(() => {
        $('#main_api').val('textgenerationwebui').trigger('change');
        $('#advancedModeEnabled').prop('checked', true).trigger('input');
    });
    await page.locator('#advanced-formatting-button .drawer-toggle').click();
    await expect(page.locator('#context_presets, #instruct_presets, select[data-preset-manager-for=context], select[data-preset-manager-for=instruct]')).toHaveCount(0);
});

test('syncs a linked pair selection to another tab without cascading actions', async ({ page, context }) => {
    const name = 'Paired';
    await page.evaluate(async name => {
        const { getPresetManager } = await import('/scripts/preset-manager.js');
        for (const suffix of ['', '-other']) {
            await getPresetManager('context').savePreset(name + suffix, {
                name: name + suffix, story_string: `Story ${suffix}`, story_string_position: 1,
                always_force_name2: false, single_line: true,
            }, { skipUpdate: true });
            await getPresetManager('instruct').savePreset(name + suffix, {
                name: name + suffix, input_sequence: `User ${suffix}`, output_sequence: 'Assistant',
                separator_sequence: 'Legacy suffix', system_same_as_user: !suffix, enabled: false, bind_to_context: false,
            }, { skipUpdate: true });
        }
        $('#instruct_enabled').prop('checked', false).trigger('input');
        $('#instruct_bind_to_context').prop('checked', true).trigger('input').trigger('change');
    }, name);
    await expect.poll(async () => (await stored(page)).power_user.instruct.bind_to_context).toBe(true);
    const other = await context.newPage();
    await testSetup.awaitST({ page: other });
    const selections = [];
    page.on('request', request => {
        if (request.url().endsWith('/api/ui/action') && request.postDataJSON()?.type === 'presets.select') selections.push(request.postDataJSON().payload);
    });
    await page.locator('#context_template_control').click();
    await page.locator('#context_template_control').pressSequentially(name);
    await page.locator('#context_template_control').press('Enter');
    await expect(page.locator('#instruct_template_control')).toContainText(name);
    await expect(page.locator('#instruct_enabled')).toBeChecked();
    await expect(page.locator('#instruct_bind_to_context')).toBeChecked();
    await expect.poll(() => storyTexts(page)).toEqual(['Story ']);
    await expect(page.locator('#instruct_output_suffix')).toHaveValue('Legacy suffix');
    await expect(page.locator('#instruct_system_sequence')).toHaveAttribute('readonly', '');
    await expect(other.locator('#context_template_control')).toContainText(name);
    await expect(other.locator('#instruct_template_control')).toContainText(name);
    expect(selections).toEqual([{ family: 'context', name }]);

    await page.locator('#instruct_template_control').click();
    await page.locator('#instruct_template_control').pressSequentially(`${name}-other`);
    await page.locator('#instruct_template_control').press('Enter');
    await expect(page.locator('#context_template_control')).toContainText(`${name}-other`);
    await expect(page.locator('#instruct_system_sequence')).not.toHaveAttribute('readonly', '');
    await expect.poll(() => storyTexts(other)).toEqual(['Story -other']);
    expect(selections).toHaveLength(2);
    await page.evaluate(async name => {
        const { power_user } = await import('/scripts/power-user.js');
        const { autoSelectInstructPreset } = await import('/scripts/instruct-mode.js');
        power_user.model_templates_mappings['Test model'] = { instruct: name, context: name };
        await autoSelectInstructPreset('Test model');
        if (power_user.context.preset !== name || power_user.instruct.preset !== name) throw new Error('Selection returned before application');
    }, name);
    await page.reload();
    await expect(page.locator('#context_template_control')).toContainText(name);
    await expect(page.locator('#instruct_template_control')).toContainText(name);
    await other.close();
});

test('preserves metadata and global fields across context edits', async ({ page }) => {
    const name = 'Edited context';
    const panel = page.locator('#context_template_presets .st-presets');
    await panel.locator('input[type=file]').setInputFiles({ name: `${name}.json`, mimeType: 'application/json', buffer: Buffer.from(JSON.stringify({
        name, story_string: 'Original story{{#unless scenario}} No scenario.{{/unless}}', story_string_position: 1, chat_start: 'Original start',
        always_force_name2: false, single_line: true, extensions: { example: true }, custom_metadata: 7,
    })) });
    await expect(panel.getByRole('status', { name: 'Not imported' })).toContainText('{{#unless scenario}} No scenario.{{/unless}}');
    await expect.poll(() => storyTexts(page)).toEqual(['Original story']);
    await expect(page.locator('#context_chat_start')).toHaveValue('Original start');
    await expect.poll(async () => (await stored(page)).power_user.always_force_name2).toBe(false);
    const box = page.locator('#context_chat_start + .text_box');
    await box.locator('.fa-pencil').click();
    await box.locator('.cm-content').fill('Edited start');
    await box.locator('.fa-check').click();
    await expect.poll(async () => (await stored(page)).power_user.context.chat_start).toBe('Edited start');
    await panel.getByRole('button', { name: 'Restore current preset', exact: true }).click();
    await page.locator('dialog').getByRole('button', { name: 'OK', exact: true }).click();
    await expect(page.locator('#context_chat_start')).toHaveValue('Original start');
    expect(await storyTexts(page)).toEqual(['Original story']);
    await panel.getByRole('button', { name: 'Update current preset', exact: true }).click();
    await expect(panel).toHaveAttribute('aria-busy', 'false');
    await panel.getByRole('button', { name: 'Rename current preset', exact: true }).click();
    await page.locator('dialog input').fill(`${name}-renamed`);
    await page.locator('dialog').getByRole('button', { name: 'OK', exact: true }).click();
    await page.evaluate(async () => {
        const { getPresetManager } = await import('/scripts/preset-manager.js');
        await getPresetManager('context').reorderPresets();
    });
    await panel.getByRole('group', { name: 'Reorder presets', exact: true }).getByRole('button', { name: 'Apply', exact: true }).click();
    const saved = await page.evaluate(async () => {
        const { getPresetManager } = await import('/scripts/preset-manager.js');
        const manager = getPresetManager('context');
        return manager.getCompletionPresetByName(manager.getSelectedPresetName());
    });
    expect(saved.custom_metadata).toBe(7);
    expect(saved.extensions).toEqual({ example: true });
    expect(saved.always_force_name2).toBe(false);
    expect(saved.single_line).toBe(true);
    await page.reload();
    await expect(page.locator('#context_template_control')).toContainText(`${name}-renamed`);
});

test('migrates an embedded prompt from an unnamed instruct file', async ({ page }) => {
    const name = 'Unnamed instruct';
    const panel = page.locator('#instruct_template_presets .st-presets');
    await panel.locator('input[type=file]').setInputFiles({ name: `${name}.json`, mimeType: 'application/json', buffer: Buffer.from(JSON.stringify({
        input_sequence: 'Imported user', output_sequence: 'Imported assistant', system_prompt: 'Embedded prompt',
    })) });
    await page.getByRole('button', { name: 'Yes', exact: true }).click();
    await expect(panel.getByRole('combobox')).toContainText(name);
    await expect(page.locator('#instruct_input_sequence')).toHaveValue('Imported user');
    await expect(page.locator('#sysprompt_control')).toContainText(`[Migrated] ${name}`);
    await expect(page.locator('#sysprompt_content')).toHaveValue('Embedded prompt');
    await expect(panel.getByRole('alert')).toHaveCount(0);
});

test('leaves both templates unchanged after a rejected linked selection', async ({ page }) => {
    const panel = page.locator('#context_template_presets .st-presets');
    const before = await page.locator('#context_template_control').textContent();
    const instruct = await page.locator('#instruct_template_control').textContent();
    await page.route('**/api/ui/action', async route => {
        if (route.request().postDataJSON().type === 'presets.select') {
            await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: false, error: 'Selection refused', views: [] }) });
        } else await route.continue();
    });
    await panel.getByRole('combobox').click();
    await panel.getByRole('combobox').press('End');
    await panel.getByRole('combobox').press('Enter');
    await expect(panel.getByRole('alert')).toHaveText('Selection refused');
    await expect(page.locator('#context_template_control')).toHaveText(before);
    await expect(page.locator('#instruct_template_control')).toHaveText(instruct);
});

test('tells an instruct sequence set to empty from one not set', async ({ page }) => {
    const name = 'Empty sequences';
    const panel = page.locator('#instruct_template_presets .st-presets');
    await panel.locator('input[type=file]').setInputFiles({ name: `${name}.json`, mimeType: 'application/json', buffer: Buffer.from(JSON.stringify({
        name, input_sequence: 'U', output_sequence: 'A', last_output_sequence: null, first_output_sequence: '',
    })) });
    await expect(panel.getByRole('combobox')).toContainText(name);
    await page.locator('#InstructSequencesColumn summary', { hasText: 'Misc. Sequences' }).click();
    const lastEmpty = page.locator('#instruct_last_output_sequence_empty');
    const firstEmpty = page.locator('#instruct_first_output_sequence_empty');
    await expect(lastEmpty).toBeChecked();
    await expect(firstEmpty).not.toBeChecked();
    await expect.poll(async () => (await stored(page)).power_user.instruct.last_output_sequence).toBe(null);

    await firstEmpty.check();
    await lastEmpty.uncheck();
    await expect.poll(async () => {
        const { first_output_sequence, last_output_sequence } = (await stored(page)).power_user.instruct;
        return { first_output_sequence, last_output_sequence };
    }).toEqual({ first_output_sequence: null, last_output_sequence: '' });

    await panel.getByRole('button', { name: 'Update current preset', exact: true }).click();
    await expect(panel).toHaveAttribute('aria-busy', 'false');
    await page.reload();
    await page.locator('#advanced-formatting-button .drawer-toggle').click();
    await page.locator('#InstructSequencesColumn summary', { hasText: 'Misc. Sequences' }).click();
    await expect(firstEmpty).toBeChecked();
    await expect(lastEmpty).not.toBeChecked();
    const saved = await page.evaluate(async name => {
        const { getPresetManager } = await import('/scripts/preset-manager.js');
        const { first_output_sequence, last_output_sequence } = getPresetManager('instruct').getCompletionPresetByName(name);
        return { first_output_sequence, last_output_sequence };
    }, name);
    expect(saved).toEqual({ first_output_sequence: null, last_output_sequence: '' });
});
