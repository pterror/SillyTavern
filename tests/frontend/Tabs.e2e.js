import { test, expect } from './fixtures.js';
import {
    act,
    beginWith,
    characterRows,
    chatBox,
    closeOf,
    createCharacters,
    currentTab,
    deleteCharacters,
    fromTabMenu,
    goToLine,
    messagesIn,
    newTabButton,
    openCharactersPage,
    seraphina,
    setSetting,
    testSetup,
    topTabs,
    windowTabs,
} from './frontent-test-utils.js';

const tabs = windowTabs;

/** @param {import('@playwright/test').Page} page */
const seraphinaTab = page => tabs(page).filter({ hasText: 'Seraphina' });

/** @param {import('@playwright/test').Page} page */
const seraphinaRow = page => characterRows(page).locator('.character_select', { hasText: 'Seraphina' }).first();

/** @param {import('@playwright/test').Locator} tab */
const tentative = tab => tab.locator('[data-part=tab-label][data-tentative]');

/** @param {import('@playwright/test').Page} page */
const launcher = (page) =>
    page.locator('#tab_strip .layout-launcher').getByRole('heading', { name: 'Recent', exact: true });

/** @param {import('@playwright/test').Page} page */
const launcherRows = (page) =>
    page.locator('#tab_strip .layout-launcher').getByRole('treegrid', { name: 'Recent', exact: true }).getByRole('row');

/** @param {import('@playwright/test').Page} page */
const newTab = page => newTabButton(page).click();

/**
 * Says "hello" to Seraphina, then opens and selects a New tab after that one.
 * @param {import('@playwright/test').Page} page
 * @returns {Promise<string>} Seraphina's id
 */
async function launcherWithALine(page) {
    await testSetup.awaitST({ page });
    const character = await seraphina(page);
    await goToLine(page, [character], [{ text: 'hello' }]);
    await newTab(page);
    await expect(tabs(page).nth(1)).toHaveAttribute('aria-selected', 'true');
    await expect(launcherRows(page).filter({ hasText: 'hello' })).toHaveCount(1);
    return character;
}

test.describe('tabs', () => {
    test('starts with one layout tab holding one group with an empty tab, with no top strip', async ({ page }) => {
        await testSetup.awaitST({ page });
        // The top strip shows once there is a second layout tab.
        await expect(topTabs(page)).toHaveCount(0);
        await expect(page.locator('#tab_strip .layout-grid > .layout-cell')).toHaveCount(1);
        await expect(tabs(page)).toHaveCount(1);
        await expect(tabs(page).first()).toHaveAttribute('aria-selected', 'true');
        await expect(tabs(page).first()).toContainText('New tab');

        await beginWith(page, [await seraphina(page)]);
        await expect(tabs(page)).toHaveCount(1);
        await expect(tabs(page).first()).toHaveAttribute('aria-selected', 'true');
        await expect(tabs(page).first()).toContainText('Seraphina');
        await expect(launcher(page)).toBeHidden();

        await newTab(page);
        await expect(tabs(page)).toHaveCount(2);
        await expect(tabs(page).nth(1)).toHaveAttribute('aria-selected', 'true');
        await expect(chatBox(page)).toHaveCount(0);
        await expect(launcher(page)).toBeVisible();
    });

    test('shows the character\'s picture, and the new one after it is cropped', async ({ page }) => {
        const character = await launcherWithALine(page);
        const image = tabs(page).first().locator('[data-part=picture] img');
        const row = launcherRows(page).filter({ hasText: 'hello' }).locator('[data-kit=avatar] img');
        const before = await image.getAttribute('src');
        expect(before).toBeTruthy();
        await expect(row).toHaveAttribute('src', String(before));
        await expect(tabs(page).nth(1).locator('[data-icon=start]')).toHaveCount(1);

        await act(page, 'characters.crop', { character, crop: { x: 0, y: 0, width: 100, height: 150 } });
        await expect(image).toHaveAttribute('src', /\.0-0-100-150\.webp$/, { timeout: 10000 });
        await expect(row).toHaveAttribute('src', /\.0-0-100-150\.webp$/, { timeout: 10000 });
    });

    test('tab_icons_only hides every tab title, keeping its tooltip and accessible name', async ({ page }) => {
        await launcherWithALine(page);
        await page.evaluate(async () => (await import('/scripts/new-ui-page.js')).newUi().recentHistory.open());
        await expect(tabs(page)).toHaveCount(3);
        const titles = tabs(page).locator('[data-part=tab-label] > [data-part=title]');
        await expect(titles.first()).toBeVisible();

        await setSetting(page, 'tab_icons_only', true);
        await expect.poll(() => page.evaluate(async () => (await import('/scripts/new-ui-page.js')).newUi().settings.value('tab_icons_only'))).toBe(true);
        for (const each of await titles.all()) await expect.poll(async () => (await each.boundingBox())?.width ?? 0).toBeLessThanOrEqual(1);
        await expect(tabs(page).first().locator('[data-part=picture] img')).toBeVisible();
        await page.getByRole('tab', { name: 'Seraphina', exact: true }).hover();
        await expect(page.locator('[data-kit=tooltip]')).toHaveText('Seraphina');
        await expect(page.getByRole('tab', { name: 'Recent history', exact: true })).toHaveCount(1);
        await expect(page.getByRole('tab', { name: 'New tab' })).toHaveCount(1);

        await testSetup.awaitST({ page });
        await expect.poll(() => page.evaluate(async () => (await import('/scripts/new-ui-page.js')).newUi().settings.value('tab_icons_only'))).toBe(true);
        for (const each of await titles.all()) await expect.poll(async () => (await each.boundingBox())?.width ?? 0).toBeLessThanOrEqual(1);
    });

    test('restores tabs and the active tab after reload', async ({ page }) => {
        await testSetup.awaitST({ page });
        await beginWith(page, [await seraphina(page)]);
        await expect(tabs(page).first()).toContainText('Seraphina');
        await newTab(page);
        await expect(tabs(page).nth(1)).toHaveAttribute('aria-selected', 'true');

        await testSetup.awaitST({ page });
        await expect(tabs(page)).toHaveCount(2);
        await expect(tabs(page).nth(1)).toHaveAttribute('aria-selected', 'true');
        await expect(tabs(page).first()).toContainText('Seraphina');
        await tabs(page).first().click();
        await expect(messagesIn(page).first()).toContainText('Seraphina');

        await testSetup.awaitST({ page });
        await expect(tabs(page).first()).toHaveAttribute('aria-selected', 'true');
        await expect(chatBox(page)).toBeVisible();
    });

    test('a tab of messages can be closed', async ({ page }) => {
        await testSetup.awaitST({ page });
        await beginWith(page, [await seraphina(page)]);
        await expect(tabs(page)).toHaveCount(1);
        await closeOf(tabs(page).first()).click();
        await expect(seraphinaTab(page)).toHaveCount(0);
        await expect(chatBox(page)).toHaveCount(0);
    });

    test('closes the tab with a character that is deleted', async ({ page }) => {
        await testSetup.awaitST({ page });
        const [character] = await createCharacters(page, ['Doomed'], { greetings: ['Hello.'] });
        await beginWith(page, [character]);
        await expect(tabs(page).first()).toContainText('Doomed');
        await deleteCharacters(page, [character]);
        await expect(tabs(page).filter({ hasText: 'Doomed' })).toHaveCount(0);
        await expect(chatBox(page)).toHaveCount(0);
    });

    test('Close all tabs keeps pinned tabs', async ({ page }) => {
        await launcherWithALine(page);
        await tabs(page).first().click({ button: 'right' });
        await page.locator('[data-kit=popover]').getByRole('button', { name: 'Pin tab' }).click();
        await expect(tabs(page).first().locator('[data-part=pinned]')).toHaveCount(1);
        await tabs(page).nth(1).click({ button: 'right' });
        await page.locator('[data-kit=popover]').getByRole('button', { name: 'Close all tabs' }).click();
        await expect(tabs(page)).toHaveCount(1);
        await expect(tabs(page).first()).toContainText('Seraphina');
    });

    test('Control+Shift+PageDown moves the focused tab right, and Delete closes it', async ({ page }) => {
        await launcherWithALine(page);
        await newTab(page);
        await expect(tabs(page)).toHaveCount(3);
        await tabs(page).first().focus();
        await page.keyboard.press('Control+Shift+PageDown');
        await expect(tabs(page).nth(1)).toContainText('Seraphina');
        await expect(tabs(page).nth(1)).toBeFocused();
        await page.keyboard.press('Delete');
        await expect(tabs(page)).toHaveCount(2);
        await expect(seraphinaTab(page)).toHaveCount(0);
    });

    test('a tab dragged past the end of the strip and below it moves to the end, selecting no text and scrolling nothing', async ({ page }) => {
        await testSetup.awaitST({ page });
        await newTab(page);
        await newTab(page);
        await expect(tabs(page)).toHaveCount(3);
        const strip = page.locator('#tab_strip .layout-group').getByRole('tablist', { name: 'Tabs', exact: true });
        const ids = () => strip.locator('[data-part=tab-label]').evaluateAll(labels => labels.map(label => label.getAttribute('data-item')));
        const [first, second, third] = await ids();
        const box = async (/** @type {import('@playwright/test').Locator} */ tab) =>
            /** @type {{ x: number, y: number, width: number, height: number }} */ (await tab.boundingBox());
        const from = await box(tabs(page).first());
        const end = await box(tabs(page).last());
        await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
        await page.mouse.down();
        await page.mouse.move(end.x + end.width + 200, end.y + end.height / 2, { steps: 10 });
        await page.mouse.move(end.x + end.width + 300, end.y + end.height + 200, { steps: 10 });
        await expect(tabs(page).first()).toHaveAttribute('data-dragged', '');
        expect(await page.evaluate(() => String(getSelection()))).toBe('');
        expect(await strip.evaluate(list => [list.scrollLeft, list.scrollTop])).toEqual([0, 0]);
        await page.mouse.up();
        await expect.poll(ids).toEqual([second, third, first]);
        expect(await page.evaluate(() => String(getSelection()))).toBe('');
    });

    test('a click on a character opens a tentative tab; a double click on the tab keeps it', async ({ page }) => {
        await testSetup.awaitST({ page });
        await openCharactersPage(page);
        await seraphinaRow(page).click();
        await expect(messagesIn(page).first()).toBeVisible();
        const tab = seraphinaTab(page);
        await expect(tab).toHaveAttribute('aria-selected', 'true');
        await expect(tentative(tab)).toHaveCount(1);
        await expect(tentative(tab).locator('[data-part=title]')).toHaveCSS('font-style', 'italic');
        await tab.dblclick();
        await expect(tentative(tab)).toHaveCount(0);
        await page.reload();
        await testSetup.awaitST({ page });
        await expect(tab).toHaveCount(1);
        await expect(tentative(tab)).toHaveCount(0);
    });

    test('typing in a tentative tab keeps it; Control+click opens a kept tab', async ({ page }) => {
        await testSetup.awaitST({ page });
        await openCharactersPage(page);
        await seraphinaRow(page).click();
        const tab = seraphinaTab(page);
        await expect(tentative(tab)).toHaveCount(1);
        await chatBox(page).click();
        await page.keyboard.type('hi');
        await expect(tentative(tab)).toHaveCount(0);

        await chatBox(page).fill('');
        await closeOf(currentTab(page)).click();
        await expect(tab).toHaveCount(0);
        await openCharactersPage(page);
        await seraphinaRow(page).click({ modifiers: ['Control'] });
        await expect(tab).toHaveCount(1);
        await expect(tentative(tab)).toHaveCount(0);
    });

    test('a launcher row goes to the tab that is there already, else in place of the New tab', async ({ page }) => {
        await launcherWithALine(page);
        const row = launcherRows(page).filter({ hasText: 'hello' }).getByRole('gridcell').first();
        await row.click();
        await expect(tabs(page).first()).toHaveAttribute('aria-selected', 'true');
        await expect(messagesIn(page).last()).toContainText('hello');
        await closeOf(tabs(page).first()).click();
        await expect(tabs(page)).toHaveCount(1);
        await row.click();
        await expect(messagesIn(page).last()).toContainText('hello');
        await expect(tabs(page)).toHaveCount(1);
    });

    test('Control+click on a launcher row opens it in another tab, which is kept', async ({ page }) => {
        await launcherWithALine(page);
        await launcherRows(page).filter({ hasText: 'hello' }).getByRole('gridcell').first().click({ modifiers: ['Control'] });
        await expect(tabs(page).nth(1)).toContainText('Seraphina');
        await expect(tabs(page).nth(1)).toHaveAttribute('aria-selected', 'true');
        await expect(messagesIn(page).last()).toContainText('hello');
        await expect(tentative(tabs(page).nth(1))).toHaveCount(0);
        await expect(tabs(page)).toHaveCount(2);
    });

    test('the launcher lists the pages; opening one fills the empty tab, though the page has a tab already', async ({ page }) => {
        await testSetup.awaitST({ page });
        await expect(tabs(page)).toHaveCount(1);
        await page.evaluate(async () => (await import('/scripts/new-ui-page.js')).newUi().recentHistory.open());
        await expect(tabs(page)).toHaveCount(2);
        await newTab(page);
        await expect(tabs(page)).toHaveCount(3);
        await expect(page.locator('#tab_strip .layout-launcher').getByRole('heading', { name: 'Pages' })).toBeVisible();
        await page.locator('#tab_strip .layout-launcher').getByRole('button', { name: 'Recent history', exact: true }).click();
        await expect(tabs(page)).toHaveCount(3);
        await expect(tabs(page).nth(2)).toHaveAccessibleName('Recent history');
        await expect(tabs(page).nth(2)).toHaveAttribute('aria-selected', 'true');
        await expect(page.getByRole('tab', { name: 'Recent history', exact: true })).toHaveCount(2);
    });

    test('a rail page entry opens its page in the tab, and in a new tab on Ctrl, Cmd or Shift with a click or on a middle click', async ({ page }) => {
        await testSetup.awaitST({ page });
        const entry = page.locator('#rail').getByRole('button', { name: 'Recent history', exact: true });
        const opened = page.getByRole('tab', { name: 'Recent history', exact: true });
        await entry.click();
        await expect(opened).toHaveCount(1);
        await entry.click();
        await expect(opened).toHaveCount(1);
        await entry.click({ modifiers: ['ControlOrMeta'] });
        await expect(opened).toHaveCount(2);
        await entry.click({ modifiers: ['Shift'] });
        await expect(opened).toHaveCount(3);
        await entry.click({ button: 'middle' });
        await expect(opened).toHaveCount(4);
    });
});

test.describe('launcher', () => {
    test('pins, renames and deletes a launcher row from its actions cell', async ({ page }) => {
        await launcherWithALine(page);
        const row = () => launcherRows(page).filter({ hasText: 'hello' });
        /** @param {string} name */
        const act = async (name) => {
            await row().getByRole('gridcell', { name: 'More' }).click();
            await row().getByRole('menu').getByRole('menuitem', { name, exact: true }).click();
        };

        await act('Pin');
        await expect(row()).toContainText('Pinned');
        await expect(launcherRows(page).first()).toContainText('hello');

        await act('Rename');
        const naming = page.getByRole('dialog', { name: 'Rename Line' });
        await naming.getByRole('textbox', { name: 'Name' }).fill('Kept line');
        await naming.getByRole('button', { name: 'Rename' }).click();
        await expect(row()).toContainText('Kept line');

        await act('Unpin');
        await expect(row()).not.toContainText('Pinned');

        await act('Delete');
        await page.getByRole('dialog', { name: 'Delete this line?' }).getByRole('button', { name: 'Delete' }).click();
        await expect(row()).toHaveCount(0);
    });

    test('starts with a character from the launcher’s picker', async ({ page }) => {
        await testSetup.awaitST({ page });
        await newTab(page);
        await page
            .locator('#tab_strip .layout-launcher')
            .getByRole('combobox', { name: 'Start New with Character…' })
            .fill('Sera');
        await page.getByRole('option', { name: 'Seraphina' }).click();
        await expect(tabs(page).nth(1)).toContainText('Seraphina');
        await expect(tabs(page)).toHaveCount(2);
        await expect(messagesIn(page).first()).toContainText('Seraphina');
    });
});

test.describe('layouts', () => {
    const fromMenu = fromTabMenu;
    const groups = (/** @type {import('@playwright/test').Page} */ page) => page.locator('#tab_strip .layout-grid .layout-group');
    const messages = (/** @type {import('@playwright/test').Locator} */ group) => group.getByRole('feed', { name: 'Messages' });

    test('Split right puts the messages in a second grid cell; moving them back leaves that group empty, with the launcher', async ({ page }) => {
        await launcherWithALine(page);
        await fromMenu(page, tabs(page).first(), 'Split right');
        await expect(page.locator('#tab_strip .layout-grid > .layout-cell')).toHaveCount(2);
        await expect(messages(groups(page).nth(1))).toContainText('hello');
        await expect(groups(page).nth(0).locator('.layout-launcher')).toBeVisible();

        await fromMenu(page, groups(page).nth(1).getByRole('tab').first(), 'Move to group 1');
        await expect(groups(page)).toHaveCount(2);
        await expect(messages(groups(page).nth(0))).toBeVisible();
        await expect(groups(page).nth(1).locator('.layout-launcher')).toBeVisible();

        await testSetup.awaitST({ page });
        await expect(page.locator('#tab_strip .layout-grid > .layout-cell')).toHaveCount(2);
    });

    test('tab.newLayout adds a second layout tab, which shows the top strip; closing it hides the strip again', async ({ page }) => {
        await testSetup.awaitST({ page });
        const top = topTabs(page);
        await expect(tabs(page)).toHaveCount(1);
        await expect(top).toHaveCount(0);
        await page.keyboard.press('Alt+l');
        await expect(top).toHaveText(['Layout', 'Layout']);
        await expect(top.nth(1)).toHaveAttribute('aria-selected', 'true');
        await closeOf(top.nth(1)).click();
        await expect(top).toHaveCount(0);
        await expect(tabs(page).first()).toContainText('New tab');
    });

    test('at 800px width draws only the focused group', async ({ page }) => {
        await launcherWithALine(page);
        await fromMenu(page, tabs(page).first(), 'Split right');
        await expect(groups(page)).toHaveCount(2);
        await page.setViewportSize({ width: 800, height: 700 });
        const drawn = page.locator('#tab_strip .layout-group');
        await expect(drawn).toHaveCount(1);
        await expect(messages(drawn)).toBeVisible();
    });
});
