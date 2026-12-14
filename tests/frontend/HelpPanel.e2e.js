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
 * @param {string} [topic]
 */
async function openHelp(page, topic = '') {
    const rejected = await page.evaluate(async (topic) => (await import('/scripts/new-ui-page.js')).newUi().help.open(topic), topic);
    expect(rejected).toBeNull();
}

/**
 * Opens a chat, whose tab has the chat box.
 * @param {import('@playwright/test').Page} page
 */
async function openChat(page) {
    await page.evaluate(async () => {
        await window['stTest'].context().openCharacterChat('default_Seraphina.png');
    });
    await expect(chatBox(page)).toBeVisible();
}

/** @param {import('@playwright/test').Page} page */
const tabs = page => page.locator('#tab_strip [role=tab]');
/** @param {import('@playwright/test').Page} page */
const helpTab = page => tabs(page).filter({ hasText: 'Help' });
/** @param {import('@playwright/test').Page} page */
const panel = page => page.locator('.page-tab[data-page="help"]');

test.describe('Help', () => {
    test.beforeEach(testSetup.awaitST);

    test.beforeEach(async ({ page }) => {
        await awaitAppReady(page);
        await page.setViewportSize({ width: 1400, height: 900 });
    });

    test('opens in a tab of its own, which closes with its close button', async ({ page }) => {
        await openHelp(page, 'hotkeys');
        await expect(helpTab(page)).toHaveAttribute('aria-selected', 'true');
        await expect(panel(page).locator('.hotkeyList')).toBeVisible();
        await helpTab(page).locator('.tab-strip-close').click();
        await expect(helpTab(page)).toHaveCount(0);
        await expect(panel(page)).toHaveCount(0);
    });

    test('focuses search on Ctrl+F only while its tab is active', async ({ page }) => {
        await openChat(page);
        await openHelp(page);
        await page.keyboard.press('Control+f');
        await expect(panel(page).locator('.helpSearch')).toBeFocused();

        await tabs(page).filter({ hasText: 'Seraphina' }).click();
        await chatBox(page).click();
        await page.keyboard.press('Control+f');
        await expect(panel(page).locator('.helpSearch')).not.toBeFocused();
        await expect(panel(page)).toBeHidden();
    });

    test('keeps one tab, showing the topic last asked for', async ({ page }) => {
        await openChat(page);
        await openHelp(page, 'hotkeys');
        await tabs(page).filter({ hasText: 'Seraphina' }).click();
        await openHelp(page, 'format');
        await expect(helpTab(page)).toHaveCount(1);
        await expect(helpTab(page)).toHaveAttribute('aria-selected', 'true');
        await expect(panel(page).locator('.helpTopic.active')).toHaveAttribute('data-topic', 'format');
    });

    test('leaves the chat usable beside it when drawers are stacked', async ({ page }) => {
        await openChat(page);
        await setStackedDrawers(page, true);
        await openHelp(page);
        await tabs(page).filter({ hasText: 'Seraphina' }).click();
        await chatBox(page).click();
        await page.keyboard.type('still usable');
        await expect(chatBox(page)).toHaveText('still usable');
        await expect(helpTab(page)).toHaveCount(1);
    });

    test('hides the topic list behind a menu button on narrow screens', async ({ page }) => {
        await page.setViewportSize({ width: 800, height: 900 });
        await openHelp(page);
        const nav = panel(page).locator('.helpNav');
        const button = panel(page).locator('.helpMenuButton');
        await expect(nav).toBeHidden();
        await expect(button).toBeVisible();
        await button.click();
        await expect(nav).toBeVisible();
        await expect(panel(page).locator('.helpSearch')).toBeVisible();
        await panel(page).locator('.helpTopic[data-topic="hotkeys"]').click();
        await expect(nav).toBeHidden();
        await expect(panel(page).locator('.hotkeyList')).toBeVisible();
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

    test('shows the cheatsheet while Ctrl is held and keeps chat focus', async ({ page }) => {
        await openChat(page);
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
});
