import fs from 'node:fs';
import { retype } from './tag-manager-utils.js';
import { test, expect } from './fixtures.js';
import { testSetup } from './frontent-test-utils.js';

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

/**
 * What preset `name` states, as the server stores it; undefined once it is gone.
 * @param {import('@playwright/test').Page} page
 * @param {string} name
 */
const stored = (page, name) => page.evaluate(name => {
    // @ts-ignore
    return stTest.context().newUi.presets.all().find(preset => preset.name === name)?.settings;
}, name);

/** @param {import('@playwright/test').Page} page */
async function openPresets(page) {
    await page.locator('#leftNavDrawerIcon').click();
    await page.locator('.settings_open_presets:visible').first().click();
    await expect(page.getByRole('listbox', { name: 'Presets', exact: true })).toBeVisible({ timeout: 10000 });
}

test.describe('Presets page', () => {
    test.beforeEach(testSetup.awaitST);

    test('edits a preset as a level: changes, adds and removes its settings, then deletes it', async ({ page }) => {
        await act(page, 'view.open', { key: 'presets' });
        const name = 'E2E warm';
        expect((await act(page, 'presets.all.import', { name, settings: { 'chat/temperature': 1.3 }, overwrite: false })).ok).toBe(true);
        await expect.poll(() => stored(page, name)).toEqual({ 'chat/temperature': 1.3 });

        await openPresets(page);
        await page.getByRole('listbox', { name: 'Presets', exact: true }).getByRole('option', { name }).click();
        const detail = page.locator('[data-kit=section]').filter({ has: page.getByRole('heading', { name, exact: true }) });
        const temperature = detail.locator('[data-setting="chat/temperature"]');
        const number = temperature.getByRole('spinbutton');
        await expect(number).toHaveAttribute('aria-valuenow', '1.3');

        await retype(number, '0.5');
        await number.press('Enter');
        await expect.poll(() => stored(page, name)).toEqual({ 'chat/temperature': 0.5 });

        const add = detail.getByRole('combobox', { name: 'Add a setting', exact: true });
        await retype(add, 'Top P');
        const option = page.locator(`[id="${await add.getAttribute('aria-controls')}"]`).getByRole('option', { name: 'Top P', exact: true });
        await expect(option).toHaveCount(1);
        await option.click();
        // The Top P of the tab's connection: the test user's is text completion.
        await expect.poll(async () => Object.keys(await stored(page, name) ?? {}).sort()).toEqual(['chat/temperature', 'text/top_p']);
        await expect(detail.locator('[data-setting="text/top_p"]')).toBeVisible();

        await temperature.getByRole('button', { name: 'Remove this setting', exact: true }).click();
        await expect.poll(async () => Object.keys(await stored(page, name) ?? {})).toEqual(['text/top_p']);

        await detail.getByRole('button', { name: 'Delete', exact: true }).click();
        await page.getByRole('dialog', { name: 'Delete preset', exact: true }).getByRole('button', { name: 'Delete', exact: true }).click();
        await expect.poll(() => stored(page, name)).toBeUndefined();
        await expect(page.getByText('Choose a preset to see what it sets.')).toBeVisible();
    });

    test('imports a preset file, replacing one of its name once asked, and exports it', async ({ page }) => {
        await act(page, 'view.open', { key: 'presets' });
        const name = 'E2E imported';
        await openPresets(page);
        const choose = async (/** @type {object} */ file) => {
            const chooser = page.waitForEvent('filechooser');
            await page.getByRole('button', { name: 'Import preset', exact: true }).click();
            await (await chooser).setFiles({ name: 'preset.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(file)) });
        };
        await choose({ name, settings: { 'chat/temperature': 0.8 } });
        await expect.poll(() => stored(page, name)).toEqual({ 'chat/temperature': 0.8 });

        await choose({ name, settings: { 'chat/temperature': 0.3 } });
        await page.getByRole('dialog', { name: 'Replace preset', exact: true }).getByRole('button', { name: 'Replace', exact: true }).click();
        await expect.poll(() => stored(page, name)).toEqual({ 'chat/temperature': 0.3 });

        await page.getByRole('listbox', { name: 'Presets', exact: true }).getByRole('option', { name }).click();
        const downloaded = page.waitForEvent('download');
        await page.getByRole('button', { name: 'Export', exact: true }).click();
        const download = await downloaded;
        expect(download.suggestedFilename()).toBe(`${name}.json`);
        const saved = await download.path();
        expect(JSON.parse(fs.readFileSync(saved, 'utf8'))).toEqual({ name, settings: { 'chat/temperature': 0.3 } });
    });
});
