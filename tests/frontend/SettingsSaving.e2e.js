import { test, expect } from './fixtures.js';
import { testSetup, awaitPowerUserSettingStored } from './frontent-test-utils.js';

/**
 * @param {import('@playwright/test').Page} page
 * @param {string} type
 * @param {unknown} payload
 */
async function act(page, type, payload) {
    return page.evaluate(async ({ type, payload }) => {
        // @ts-ignore
        const headers = stTest.context().getRequestHeaders();
        const response = await fetch('/api/ui/action', { method: 'POST', headers, body: JSON.stringify({ type, payload }) });
        return response.json();
    }, { type, payload });
}

/** @param {import('@playwright/test').Page} page */
function recordSaves(page) {
    const saves = [];
    page.on('request', request => {
        const path = new URL(request.url()).pathname;
        if (request.method() === 'POST' && path.startsWith('/api/settings/save')) saves.push(`${path} ${request.postData()?.slice(0, 200)}`);
    });
    return saves;
}

test('saveSettingsDebounced: saves on a change, not on page load', async ({ page }) => {
    const saves = recordSaves(page);
    await testSetup.awaitST({ page });
    await page.waitForTimeout(3000);
    expect(saves).toEqual([]);

    await page.evaluate(() => {
        // @ts-ignore
        const { powerUserSettings, saveSettingsDebounced } = stTest.context();
        powerUserSettings.main_text_color = 'rgb(1, 2, 3)';
        saveSettingsDebounced('power_user.main_text_color');
    });
    await expect.poll(() => saves.length, { timeout: 10000 }).toBe(1);
    expect(saves[0]).toContain('main_text_color');
});

test('presets.all.switchOn: applies the Azure theme, also after reload', async ({ page }) => {
    await testSetup.awaitST({ page });
    const shownTheme = () => page.evaluate(() => {
        // @ts-ignore
        const { main_text_color, shadow_width } = stTest.context().powerUserSettings;
        return { main_text_color, shadow_width, css: document.documentElement.style.getPropertyValue('--SmartThemeBodyColor') };
    });
    // Bundled themes are "Start from" sources, not presets a user has (bf469de56): store Azure from its source first.
    expect((await act(page, 'presets.all.create', { name: 'Azure', builtIn: 'theme/Azure' })).ok).toBe(true);
    expect((await act(page, 'presets.all.switchOn', { name: 'Azure' })).ok).toBe(true);
    const azure = { main_text_color: 'rgba(171, 198, 223, 1)', shadow_width: 5, css: 'rgba(171, 198, 223, 1)' };
    await expect.poll(shownTheme).toEqual(azure);
    await page.reload();
    await testSetup.awaitST({ page });
    expect(await shownTheme()).toEqual(azure);
});

test('main_text_color: sets --SmartThemeBodyColor after reload', async ({ page }) => {
    await testSetup.awaitST({ page });
    const color = 'rgba(12, 34, 56, 1)';
    await page.evaluate((color) => {
        // @ts-ignore
        const { powerUserSettings, saveSettingsDebounced } = stTest.context();
        powerUserSettings.main_text_color = color;
        saveSettingsDebounced('power_user.main_text_color');
    }, color);
    await awaitPowerUserSettingStored(page, 'main_text_color');
    await page.reload();
    await testSetup.awaitST({ page });
    expect(await page.evaluate(() => document.documentElement.style.getPropertyValue('--SmartThemeBodyColor'))).toBe(color);
});

test('#ui_preset_import_file imports a theme; #ui_preset_export_button exports it under the given name', async ({ page }) => {
    await testSetup.awaitST({ page });
    await page.locator('#user-settings-button .drawer-toggle').click();
    const theme = { name: 'E2E Theme', main_text_color: 'rgba(9, 8, 7, 1)', shadow_width: 3 };
    await page.locator('#ui_preset_import_file').setInputFiles({ name: 'E2E Theme.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(theme)) });
    // @ts-ignore
    await expect.poll(() => page.evaluate(() => stTest.context().powerUserSettings.main_text_color)).toBe(theme.main_text_color);
    await expect.poll(() => page.evaluate(() => document.documentElement.style.getPropertyValue('--SmartThemeBodyColor'))).toBe(theme.main_text_color);

    await page.locator('#ui_preset_export_button').click();
    const input = page.locator('dialog[open] .popup-input');
    await expect(input).toHaveValue('E2E Theme');
    await input.fill('Renamed');
    const downloaded = page.waitForEvent('download');
    await page.locator('dialog[open] .popup-button-ok').click();
    const download = await downloaded;
    expect(download.suggestedFilename()).toBe('Renamed.json');
    const file = JSON.parse(await (await download.createReadStream()).toArray().then(chunks => Buffer.concat(chunks).toString('utf8')));
    expect(file).toMatchObject({ name: 'Renamed', main_text_color: theme.main_text_color, shadow_width: 3 });
});

test('#af_master_export: exports only the checked formatting files under the given names', async ({ page }) => {
    await testSetup.awaitST({ page });
    await page.evaluate(() => { window['$']('#af_master_export').trigger('click'); });
    const instruct = page.locator('dialog[open] input[data-name-for="instruct"]');
    // No preset of the seeded store gives the instruct settings (bundled presets aren't copied to users since
    // bf469de56), so the file is named by its kind.
    await expect(instruct).toHaveValue('Instruct Template');
    await page.locator('dialog[open] input[type="checkbox"][value="context"]').uncheck();
    await page.locator('dialog[open] input[type="checkbox"][value="sysprompt"]').uncheck();
    await page.locator('dialog[open] input[type="checkbox"][value="reasoning"]').uncheck();
    await page.locator('dialog[open] input[type="checkbox"][value="srw"]').uncheck();
    await instruct.fill('My Instruct');
    const downloaded = page.waitForEvent('download');
    await page.locator('dialog[open] .popup-button-ok').click();
    const download = await downloaded;
    const file = JSON.parse(await (await download.createReadStream()).toArray().then(chunks => Buffer.concat(chunks).toString('utf8')));
    expect(Object.keys(file)).toEqual(['instruct']);
    expect(file.instruct.name).toBe('My Instruct');
});
