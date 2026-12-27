import { test, expect } from './fixtures.js';
import { chatBox, goToLine, messagesIn, seraphina, testSetup } from './frontent-test-utils.js';

const MOD = process.platform === 'darwin' ? 'Meta' : 'Control';

/**
 * Goes to a line with Seraphina, a message of the user and a reply.
 * @param {import('@playwright/test').Page} page
 */
async function openChat(page) {
    await testSetup.awaitST({ page });
    const speaker = await seraphina(page);
    await goToLine(page, [speaker], [{ text: 'hello' }, { as: 'character', speaker, text: 'second reply' }]);
}

test.describe('commands', () => {
    test('.commandPalette opens on Ctrl+K and runs a filtered command', async ({ page }) => {
        await openChat(page);
        await chatBox(page).click();
        await page.keyboard.press(`${MOD}+k`);
        const palette = page.locator('.commandPalette');
        await expect(palette).toBeVisible();
        expect(await palette.evaluate(element => element.matches(':popover-open'))).toBe(true);
        await expect(page.locator('.commandPaletteField')).toBeFocused();
        await page.keyboard.type('edit last');
        await expect(palette.locator('[role=option]').first()).toContainText('Edit Last Message');
        await page.keyboard.press('Enter');
        await expect(palette).toBeHidden();
        const editor = messagesIn(page).last().getByRole('textbox', { name: 'Edit message' });
        await expect(editor).toBeFocused();
        await page.keyboard.press('Escape');
        await expect(editor).toHaveCount(0);
    });

    test('.commandPalette opens on Ctrl+Shift+P and closes on Escape', async ({ page }) => {
        await openChat(page);
        await chatBox(page).click();
        await page.keyboard.press(`${MOD}+Shift+p`);
        await expect(page.locator('.commandPaletteField')).toBeFocused();
        await page.keyboard.press('Escape');
        await expect(page.locator('.commandPalette')).toBeHidden();
        await expect(chatBox(page)).toBeFocused();
    });

    test('Escape closes .commandPalette but not an open drawer', async ({ page }) => {
        await openChat(page);
        await page.locator('#user-settings-button .drawer-toggle').click();
        await expect(page.locator('#user-settings-block')).toHaveClass(/openDrawer/);
        await page.keyboard.press(`${MOD}+k`);
        await expect(page.locator('.commandPaletteField')).toBeFocused();
        await page.keyboard.press('Escape');
        await expect(page.locator('.commandPalette')).toBeHidden();
        await expect(page.locator('#user-settings-block')).toHaveClass(/openDrawer/);
    });

    test('#key_settings rebinds, persists and resets keys.show', async ({ page }) => {
        await openChat(page);
        const kept = () => page.evaluate(async () => (await import('/scripts/power-user.js')).power_user.keybindings);
        const cheatsheet = page.locator('.commandCheatsheet:popover-open');
        await page.locator('#user-settings-button .drawer-icon').click();
        await expect(page.locator('#user-settings-block')).toHaveClass(/openDrawer/);
        const keySettings = page.locator('dialog:modal:has(#key_settings)');
        const openKeySettings = async () => {
            await page.locator('#open_key_settings').click();
            await expect(keySettings).toBeVisible();
        };
        // Page keybindings don't run while #key_settings is open, so close it before pressing them.
        const closeKeySettings = async () => {
            await page.keyboard.press('Escape');
            await expect(keySettings).toHaveCount(0);
        };
        await openKeySettings();
        const row = keySettings.locator('.keyBindings [role=group] > div', { has: page.locator('xpath=span[1][normalize-space()="Keyboard shortcuts"]') });
        await expect(row.locator('[data-keybinds=keys]')).toHaveCount(1);

        await row.locator('[data-keybinds=add]', { hasText: 'Key' }).click();
        await expect(row.locator('[data-keybinds=prompt]')).toBeVisible();
        await page.keyboard.press(`${MOD}+Shift+y`);
        await expect(row.locator('[data-keybinds=keys]')).toHaveCount(2);
        await expect(row).toHaveAttribute('data-changed', '');
        expect(await kept()).toEqual({ 'keys.show': { keys: ['shift+slash', '$mod+shift+y'] } });

        await closeKeySettings();
        await page.keyboard.press(`${MOD}+Shift+y`);
        await expect(cheatsheet).toBeVisible();
        await page.keyboard.press('Escape');
        await expect(cheatsheet).toHaveCount(0);
        await openKeySettings();

        // Recording a key bound to another command shows a conflict without running that command.
        await row.locator('[data-keybinds=keys]').last().click();
        await page.keyboard.press(`${MOD}+k`);
        await expect(row.locator('[data-keybinds=conflict]')).toContainText('Command palette');
        await expect(page.locator('.commandPalette')).toBeHidden();
        await row.locator('[data-keybinds=cancel]').click();
        await expect(row.locator('[data-keybinds=conflict]')).toHaveCount(0);

        await row.locator('[data-keybinds=reset]').click();
        await expect(row.locator('[data-keybinds=keys]')).toHaveCount(1);
        await expect(row).not.toHaveAttribute('data-changed', '');
        expect(await kept()).toEqual({});
        await closeKeySettings();
        await page.keyboard.press(`${MOD}+Shift+y`);
        await expect(cheatsheet).toHaveCount(0);
    });

    test('.commandPaletteField is in the tab strip, opens on a click and finds by an alias', async ({ page }) => {
        await openChat(page);
        const field = page.locator('#tab_strip .commandPaletteField');
        await expect(field).toBeVisible();
        await expect(field).toHaveAttribute('placeholder', /K\)$/);
        const palette = page.locator('.commandPalette');
        await expect(palette).toBeHidden();
        await field.click();
        await expect(palette).toBeVisible();
        await page.keyboard.type('lorebooks');
        const first = palette.locator('[role=option]').first();
        await expect(first).toContainText('Worlds');
        await expect(first.locator('.command-alias')).toHaveText('Lorebooks');
        // A label is found before an alias, and names none.
        await field.fill('world');
        await expect(first).toContainText('Add World');
        await expect(first.locator('.command-alias')).toHaveCount(0);
        await field.fill('/regen');
        await expect(first).toContainText('Regenerate');
        await expect(first.locator('.command-alias')).toHaveText('/regenerate');
        await page.keyboard.press('Escape');
        await expect(palette).toBeHidden();
        await expect(field).toHaveValue('');
        await expect(field).not.toBeFocused();
    });

    test('.keys-page keeps the aliases typed for a command, beside its keys', async ({ page }) => {
        await openChat(page);
        const kept = () => page.evaluate(async () => (await import('/scripts/power-user.js')).power_user.keybindings);
        const palette = page.locator('.commandPalette');
        await page.keyboard.press(`${MOD}+k`);
        await page.keyboard.type('hotkeys');
        await palette.locator('[role=option]', { hasText: /^Keyboard ShortcutsHotkeys$/ }).click();
        const keys = page.locator('.page-tab:not([hidden]) .keys-page');
        await expect(keys).toBeVisible();
        const rowOf = (/** @type {string} */ label) => keys.locator('[role=group] > div', { has: page.locator(`xpath=span[1][normalize-space()="${label}"]`) });
        await expect(rowOf('Regenerate Last Reply').locator('[data-keybinds=aliases] small')).toHaveText('/regenerate, /regen, Reroll');
        const row = rowOf('New tab');
        const aliases = row.locator('[data-keybinds=aliases] input');
        await aliases.fill('fresh tab, blank');
        await aliases.press('Enter');
        expect(await kept()).toEqual({ 'tab.new': { aliases: ['fresh tab', 'blank'] } });
        await expect(aliases).toBeFocused();

        await page.keyboard.press(`${MOD}+k`);
        await page.keyboard.type('blank');
        const first = palette.locator('[role=option]').first();
        await expect(first).toContainText('New tab');
        await expect(first.locator('.command-alias')).toHaveText('blank');
        await page.keyboard.press('Escape');
        await expect(aliases).toBeFocused();

        // A change of the command's keys leaves its aliases.
        await row.locator('[data-keybinds=add]', { hasText: 'Key' }).click();
        await page.keyboard.press(`${MOD}+Shift+y`);
        await expect(row.locator('[data-keybinds=keys]')).toHaveCount(2);
        expect(await kept()).toEqual({ 'tab.new': { keys: ['alt+n', '$mod+shift+y'], aliases: ['fresh tab', 'blank'] } });
        await row.locator('[data-keybinds=reset]').click();
        expect(await kept()).toEqual({ 'tab.new': { aliases: ['fresh tab', 'blank'] } });
        await expect(aliases).toHaveValue('fresh tab, blank');
        await aliases.fill('');
        await aliases.press('Enter');
        expect(await kept()).toEqual({});
    });

    /**
     * Returns the .commandCheatsheet row text for 'Continue the last message'.
     * @param {import('@playwright/test').Page} page
     */
    async function continueKeys(page) {
        await openChat(page);
        await page.locator('body').click({ position: { x: 1, y: 1 } });
        await page.keyboard.press('Shift+Slash');
        const row = page.locator('.commandCheatsheet:popover-open [role=group] > div', { hasText: 'Continue the last message' });
        await expect(row).toBeVisible();
        return (await row.textContent()) ?? '';
    }

    test('cheatsheet names modifiers as Alt off macOS', async ({ page }) => {
        const keys = await continueKeys(page);
        expect(keys).toContain('Alt');
        expect(keys).toContain('↵');
    });

    test('cheatsheet names modifiers as symbols on macOS', async ({ page }) => {
        await page.addInitScript(() => Object.defineProperty(Navigator.prototype, 'platform', { get: () => 'MacIntel' }));
        const keys = await continueKeys(page);
        expect(keys).toContain('⌥');
        expect(keys).toContain('↵');
        expect(keys).not.toContain('Alt');
    });

    test('runs undo, redo and select all on the focused editor', async ({ page }) => {
        await openChat(page);
        const box = chatBox(page);
        await box.click();
        await page.keyboard.type('one two');
        await expect(box).toHaveText('one two');
        await page.keyboard.press(`${MOD}+z`);
        await expect(box).not.toHaveText('one two');
        await page.keyboard.press(`${MOD}+Shift+z`);
        await expect(box).toHaveText('one two');
        await page.keyboard.press(`${MOD}+z`);
        await expect(box).not.toHaveText('one two');
        await page.keyboard.press(`${MOD}+k`);
        await page.keyboard.type('Redo');
        await page.keyboard.press('Enter');
        await expect(box).toHaveText('one two');
        await page.keyboard.press(`${MOD}+k`);
        await page.keyboard.type('Undo');
        await page.keyboard.press('Enter');
        await expect(box).not.toHaveText('one two');
        await page.keyboard.press(`${MOD}+Shift+z`);
        await expect(box).toHaveText('one two');
        await page.keyboard.press(`${MOD}+a`);
        await page.keyboard.type('x');
        await expect(box).toHaveText('x');
    });

    test('redoes on Ctrl+Y outside a Mac', async ({ page }) => {
        await page.addInitScript(() => Object.defineProperty(Navigator.prototype, 'platform', { get: () => 'Linux x86_64' }));
        await openChat(page);
        const box = chatBox(page);
        await box.click();
        await page.keyboard.type('one two');
        await page.keyboard.press('Control+z');
        await expect(box).not.toHaveText('one two');
        await page.keyboard.press('Control+y');
        await expect(box).toHaveText('one two');
    });

    test('selects the page text on Ctrl+A outside an editor', async ({ page }) => {
        await openChat(page);
        await page.locator('body').click({ position: { x: 1, y: 1 } });
        await page.keyboard.press(`${MOD}+a`);
        const selected = await page.evaluate(() => window.getSelection()?.toString() ?? '');
        expect(selected).toContain('second reply');
        await page.keyboard.press('Shift+Slash');
        const row = page.locator('.commandCheatsheet:popover-open [role=group] > div', { hasText: 'Select all' });
        await expect(row).toHaveAttribute('aria-disabled', 'true');
    });
});
