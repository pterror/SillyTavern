import { test, expect } from './fixtures.js';
import { testSetup, setStackedDrawers, chatBox } from './frontent-test-utils.js';

async function awaitAppReady(page) {
    await page.evaluate(() => new Promise(resolve => {
        const { eventSource, eventTypes } = window['stTest'].context();
        eventSource.once(eventTypes.APP_READY, resolve);
    }));
}

/**
 * @param {import('@playwright/test').Page} page
 * @param {string} command
 */
function runSlash(page, command) {
    return page.evaluate(async (text) => {
        const result = await window['stTest'].context().executeSlashCommandsWithOptions(text);
        return result?.pipe;
    }, command);
}

const panel = page => page.locator('.helpLayer');
const activeTopic = page => page.locator('.helpLayer .helpTopic.active');

test('opens Help registry entries by keyboard and focuses search on Ctrl+F', async ({ page }) => {
    await testSetup.awaitST({ page });
    await awaitAppReady(page);
    await page.setViewportSize({ width: 1400, height: 900 });
    await runSlash(page, '/help slash');
    await panel(page).getByRole('searchbox', { name: 'Search slash commands', exact: true }).fill('"echo"');
    const command = panel(page).locator('.autoComplete > button.item').filter({ has: page.locator('code.name', { hasText: /^\/echo$/ }) });
    await command.focus(); await command.press('Enter');
    await expect(command).toHaveAttribute('aria-pressed', 'true');
    await expect(panel(page).locator('.autoComplete-details h3')).toHaveText('/echo');
    await expect(panel(page).locator('.autoComplete-details')).toContainText('Arguments');
    await page.keyboard.press('Control+f');
    await expect(panel(page).locator('.helpSearch')).toBeFocused();
    await panel(page).locator('.helpTopic[data-topic="macros"]').click();
    await panel(page).getByRole('searchbox', { name: 'Search macros', exact: true }).fill('{{user}}');
    const macro = panel(page).locator('button.macro-item').filter({ has: page.locator('code.macro-signature', { hasText: /^\{\{user\}\}$/ }) });
    await macro.focus(); await macro.press('Space');
    await expect(macro).toHaveAttribute('aria-pressed', 'true');
    await expect(panel(page).locator('.macro-details')).toContainText('Returns');
    await page.keyboard.press('Escape');
    await expect(panel(page)).toHaveCount(0);
});

test.describe('Help panel', () => {
    test.beforeEach(testSetup.awaitST);

    test.beforeEach(async ({ page }) => {
        await awaitAppReady(page);
        await page.setViewportSize({ width: 1400, height: 900 });
    });

    test('opens on /help without adding to the chat or blocking', async ({ page }) => {
        const chatLength = await page.evaluate(() => window['stTest'].context().chat.length);
        expect(await runSlash(page, '/help')).toBe('');
        await expect(panel(page)).toBeVisible();
        await expect(activeTopic(page)).toHaveAttribute('data-topic', 'overview');
        expect(await page.evaluate(() => window['stTest'].context().chat.length)).toBe(chatLength);
        expect(await page.locator('dialog[open]').count()).toBe(0);

        await page.locator('#leftNavDrawerIcon').click();
        await expect(page.locator('#left-nav-panel')).toHaveClass(/openDrawer/);
        await expect(panel(page)).toBeVisible();
        await page.locator('#leftNavDrawerIcon').click();
    });

    test('swaps with the chat in front when drawers are stacked', async ({ page }) => {
        await setStackedDrawers(page, true);
        try {
            await runSlash(page, '/help');
            await page.locator('#chatDrawerIcon').click();
            await chatBox(page).click();
            await page.keyboard.type('still usable');
            await expect(chatBox(page)).toHaveText('still usable');
            await chatBox(page).fill('');
            await expect(panel(page)).toBeAttached();
        } finally {
            await setStackedDrawers(page, false);
        }
    });

    test('opens the same topic for every upstream name and number', async ({ page }) => {
        const cases = {
            slash: 'slash', commands: 'slash', slashes: 'slash', 'slash commands': 'slash', 1: 'slash',
            format: 'format', formatting: 'format', formats: 'format', 'chat formatting': 'format', 2: 'format',
            hotkeys: 'hotkeys', hotkey: 'hotkeys', 3: 'hotkeys',
            macros: 'macros', macro: 'macros', 4: 'macros',
            SLASH: 'slash', nonsense: 'overview',
        };
        for (const [name, topic] of Object.entries(cases)) {
            await runSlash(page, `/help ${name}`);
            await expect(activeTopic(page), `/help ${name}`).toHaveAttribute('data-topic', topic);
        }
        await expect(panel(page)).toHaveCount(1);
    });

    test('is the last options menu entry and opens the overview', async ({ page }) => {
        const last = page.locator('#options .options-content > a').last();
        await expect(last).toHaveId('option_help');
        await page.locator('#options_button').click();
        await page.locator('#option_help').click();
        await expect(activeTopic(page)).toHaveAttribute('data-topic', 'overview');
    });

    test('switches topics from the list and overview links', async ({ page }) => {
        await runSlash(page, '/help');
        await page.locator('.helpLayer .helpTopic[data-topic="format"]').click();
        await expect(activeTopic(page)).toHaveAttribute('data-topic', 'format');
        await expect(page.locator('.helpLayer .helpContent')).toContainText('italics');

        await page.locator('.helpLayer .helpTopic[data-topic="overview"]').click();
        await page.locator('.helpLayer .helpContent a', { hasText: 'Slash Commands' }).click();
        await expect(activeTopic(page)).toHaveAttribute('data-topic', 'slash');
        await expect(page.locator('.helpLayer .slashCommandBrowser')).toBeVisible();
    });

    test('searches every topic at once without server requests', async ({ page }) => {
        await runSlash(page, '/help');
        const search = page.locator('.helpLayer .helpSearch');
        await expect(search).toBeVisible();
        // APP_READY starts a saved-view refresh; finish it before attributing requests to Help search.
        await page.evaluate(async () => {
            const { cancelDebounce } = await import('/scripts/utils.js');
            const { printCharacters, printCharactersDebounced } = await import('/scripts/character-list.js');
            cancelDebounce(printCharactersDebounced);
            await printCharacters();
        });
        /** @type {string[]} */
        const requested = [];
        page.on('request', request => {
            if (request.url().includes('/api/')) requested.push(request.url());
        });

        await search.fill('strikethrough');
        await expect(page.locator('.helpLayer .helpSection[data-topic="hotkeys"]')).toBeVisible();
        await expect(page.locator('.helpLayer .helpTopic[data-topic="hotkeys"] .helpTopicCount')).toHaveText('1');
        await expect(page.locator('.helpLayer .helpSection[data-topic="macros"]')).toBeHidden();

        await search.fill('"echo"');
        await expect(page.locator('.helpLayer .helpSection[data-topic="slash"]')).toBeVisible();
        await expect(page.locator('.helpLayer .helpSection[data-topic="slash"] .autoComplete > :not(.isFiltered)').first()).toBeVisible();

        await search.fill('zzqqxxnomatchzz');
        await expect(page.locator('.helpLayer .helpNoResults')).toBeVisible();

        await search.fill('');
        await expect(activeTopic(page)).toHaveAttribute('data-topic', 'overview');
        expect(requested).toEqual([]);
    });

    test('hides the topic list behind a menu button on narrow screens', async ({ page }) => {
        await page.setViewportSize({ width: 800, height: 900 });
        await runSlash(page, '/help');
        const nav = page.locator('.helpLayer .helpNav');
        const button = page.locator('.helpLayer .helpMenuButton');
        await expect(nav).toBeHidden();
        await expect(button).toBeVisible();
        await button.click();
        await expect(nav).toBeVisible();
        await expect(page.locator('.helpLayer .helpSearch')).toBeVisible();
        await page.locator('.helpLayer .helpTopic[data-topic="macros"]').click();
        await expect(nav).toBeHidden();
        await expect(page.locator('.helpLayer .macroBrowser')).toBeVisible();
    });

    test('closes on X and Escape', async ({ page }) => {
        await runSlash(page, '/help');
        await page.locator('.helpLayer .editorLayerClose').click();
        await expect(panel(page)).toHaveCount(0);

        await runSlash(page, '/help');
        await page.locator('.helpLayer .helpSearch').focus();
        await page.keyboard.press('Escape');
        await expect(panel(page)).toHaveCount(0);
    });

});

test.describe('Hotkeys', () => {
    test.beforeEach(testSetup.awaitST);

    test.beforeEach(async ({ page }) => {
        await awaitAppReady(page);
        await page.setViewportSize({ width: 1400, height: 900 });
    });

    const overlay = page => page.locator('.commandCheatsheet:popover-open');
    /** @param {import('@playwright/test').Locator} locator */
    const rectOf = locator => locator.evaluate(element => element.getBoundingClientRect().toJSON());

    test('lists registered commands by category with their keys', async ({ page }) => {
        await runSlash(page, '/help hotkeys');
        const content = page.locator('.helpLayer .helpContent');
        const group = category => content.locator('.hotkeyGroup', { has: page.locator('.hotkeyGroupTitle', { hasText: new RegExp(`^${category}$`) }) });
        const row = (category, label) => group(category).locator('.hotkeyItem', { has: page.locator('.hotkeyLabel', { hasText: new RegExp(`^${label}$`) }) });
        await expect(row('Chat', 'Send message').locator('.hotkeyKeys > span').first().locator('kbd')).toHaveText(['↵']);
        await expect(row('General', 'Command palette').locator('.hotkeyKeys > span').first().locator('kbd')).toHaveText(['Ctrl', 'K']);
    });

    test('shows the cheatsheet while Ctrl is held and keeps chat focus', async ({ page }) => {
        await chatBox(page).focus();
        await page.keyboard.down('Control');
        await expect(overlay(page)).toBeVisible();
        await expect(chatBox(page)).toBeFocused();
        await page.keyboard.up('Control');
        await expect(overlay(page)).toHaveCount(0);
        await expect(chatBox(page)).toBeFocused();
    });

    test('runs a shortcut finished while the cheatsheet is visible', async ({ page }) => {
        await chatBox(page).focus();
        await page.keyboard.down('Control');
        await expect(overlay(page)).toBeVisible();
        await page.keyboard.press('Shift+P');
        await page.keyboard.up('Control');
        await expect(overlay(page)).toHaveCount(0);
        await expect(page.locator('.commandPalette [role=combobox]')).toBeFocused();
        await page.keyboard.press('Escape');
        await expect(page.locator('.commandPalette')).toBeHidden();
    });

    test('shows the cheatsheet on Shift+? and closes only it on Escape', async ({ page }) => {
        await page.locator('#user-settings-button .drawer-icon').click();
        await expect(page.locator('#user-settings-block')).toHaveClass(/openDrawer/);
        const focused = await page.evaluateHandle(() => document.activeElement);
        await page.keyboard.press('Shift+Slash');
        await expect(overlay(page)).toBeVisible();
        expect(await page.evaluate(was => document.activeElement === was, focused)).toBe(true);
        await page.keyboard.press('Escape');
        await expect(overlay(page)).toHaveCount(0);
        await expect(page.locator('#user-settings-block')).toHaveClass(/openDrawer/);
        await page.keyboard.press('Escape');
        await expect(page.locator('#user-settings-block')).toHaveClass(/closedDrawer/);
    });

    test('lays out categories side by side with keys beside commands', async ({ page }) => {
        await page.locator('body').click({ position: { x: 1, y: 1 } });
        await page.keyboard.press('Shift+Slash');
        const sheet = overlay(page);
        await expect(sheet).toHaveAttribute('role', 'region');
        await expect(sheet).toHaveAccessibleName('Keyboard shortcuts');
        await expect(sheet).toHaveAttribute('tabindex', '0');

        const group = name => sheet.locator('[role=group]', { has: page.getByText(name, { exact: true }) });
        const fields = await rectOf(group('Fields and lists'));
        const general = await rectOf(group('General'));
        expect(general.top).toBe(fields.top);
        expect(general.left).toBeGreaterThan(fields.right);

        const row = group('General').locator('div', { hasText: 'Command palette' });
        const keys = row.locator('kbd');
        await expect(keys).toHaveText(['Ctrl', 'K', 'Ctrl', 'Shift', 'P']);
        const label = await rectOf(row.locator(':scope > span').first());
        const [ctrl, k, nextCtrl] = await Promise.all([0, 1, 2].map(i => rectOf(keys.nth(i))));
        expect(Math.abs((ctrl.top + ctrl.bottom) / 2 - (label.top + label.bottom) / 2)).toBeLessThan(2);
        const inBinding = k.left - ctrl.right;
        expect(inBinding).toBeGreaterThan(0);
        expect(nextCtrl.left - k.right).toBeGreaterThan(inBinding * 2);
    });

    test('cuts the chat under the cheatsheet layer with stacked drawers', async ({ page }) => {
        await setStackedDrawers(page, true);
        await chatBox(page).focus();
        await page.keyboard.down('Control');
        await expect(overlay(page)).toBeVisible();
        await expect(page.locator('#sheld')).toHaveAttribute('data-stack-cut', 'true');
        await page.keyboard.up('Control');
        await expect(overlay(page)).toHaveCount(0);
        await expect(page.locator('#sheld')).not.toHaveAttribute('data-stack-cut', 'true');
    });

    test('stays hidden when a shortcut is pressed with Ctrl', async ({ page }) => {
        await chatBox(page).focus();
        await page.keyboard.down('Control');
        await page.keyboard.press('a');
        await page.waitForTimeout(1500);
        await expect(overlay(page)).toHaveCount(0);
        await page.keyboard.up('Control');
    });

    test('turns off with its setting', async ({ page }) => {
        await page.keyboard.down('Control');
        await expect(overlay(page)).toContainText('Command palette');
        await expect(overlay(page)).not.toContainText('at the pointer');
        await page.keyboard.up('Control');

        const toggle = page.locator('#hotkey_overlay');
        await expect(toggle).toBeChecked();
        await toggle.evaluate(el => { /** @type {HTMLInputElement} */ (el).checked = false; el.dispatchEvent(new Event('input', { bubbles: true })); });
        try {
            await page.keyboard.down('Control');
            await page.waitForTimeout(1500);
            await expect(overlay(page)).toHaveCount(0);
            await page.keyboard.up('Control');
        } finally {
            await toggle.evaluate(el => { /** @type {HTMLInputElement} */ (el).checked = true; el.dispatchEvent(new Event('input', { bubbles: true })); });
        }
    });
});
