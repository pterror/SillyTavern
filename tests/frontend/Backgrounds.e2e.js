import { test, expect } from './fixtures.js';
import { testSetup } from './frontent-test-utils.js';

/** @param {import('@playwright/test').Page} page */
const backgroundsPage = page => page.locator('.page-tab[data-page="backgrounds"]:not([hidden]) .backgrounds-page');

/** @param {import('@playwright/test').Page} page */
const tabs = page => page.locator('#tab_strip .tab-strip > [role=tab]');

/**
 * Adds an empty tab and shows it, whose background is the window's own.
 * @param {import('@playwright/test').Page} page
 */
const newTab = page => page.locator('#tab_strip .tab-strip > .tab-strip-new').click();

/**
 * Opens the Backgrounds page from the active tab.
 * @param {import('@playwright/test').Page} page
 */
async function openPage(page) {
    await page.locator('#rail [data-command="page.open.backgrounds"]').click();
    await expect(backgroundsPage(page).locator('.bg_menu_content .bg_example').first()).toBeVisible();
}

/**
 * @param {import('@playwright/test').Page} page
 * @param {string} file
 */
const systemThumb = (page, file) => backgroundsPage(page).locator(`.bg_menu_content .bg_example[bgfile="${file}"]`);

/** @param {import('@playwright/test').Page} page */
const currentBackground = page => page.locator('#bg1').evaluate(el => decodeURIComponent(el.style.backgroundImage));

/**
 * @param {import('@playwright/test').Page} page
 * @param {string[]} [besides]
 */
async function anotherBackground(page, besides = []) {
    const files = await backgroundsPage(page).locator('.bg_menu_content .bg_example:not(.selected-background)').evaluateAll(els => els.map(el => el.getAttribute('bgfile')));
    const file = files.find(f => f && !f.startsWith('_') && !besides.includes(f));
    if (!file) throw new Error('No other background to pick');
    return file;
}

/**
 * @param {import('@playwright/test').Locator} thumb
 * @param {string} action
 */
async function thumbAction(thumb, action) {
    await thumb.hover();
    await thumb.locator(`.jg-button[data-action="${action}"]`).click();
}

/** @param {import('@playwright/test').Page} page */
const dialog = page => page.locator('dialog.popup[open]');

/**
 * Opens a new character's chat in the chat tab.
 * @param {import('@playwright/test').Page} page
 * @param {string} name
 */
async function openNewChat(page, name) {
    const avatar = await page.evaluate(async (name) => {
        // @ts-ignore
        const headers = stTest.context().getRequestHeaders({ omitContentType: true });
        const form = new FormData();
        form.set('ch_name', name);
        form.set('first_mes', 'Hello.');
        return (await fetch('/api/characters/create', { method: 'POST', headers, body: form })).text();
    }, name);
    await page.evaluate(async (avatar) => {
        // @ts-ignore
        await stTest.context().getCharacters();
        // @ts-ignore
        await stTest.context().openCharacterChat(avatar);
    }, avatar);
    await expect(page.locator('#chat .mes[mesid="0"]')).toHaveCount(1);
}

/**
 * States the background setting at a level of the chat tab's places, as old code's settings writes do.
 * @param {import('@playwright/test').Page} page
 * @param {string} level
 * @param {string} file
 */
async function stateBackground(page, level, file) {
    await page.evaluate(async ({ level, file }) => {
        // @ts-ignore
        const headers = stTest.context().getRequestHeaders();
        const response = await fetch('/api/settings/state', { method: 'POST', headers, body: JSON.stringify({ name: 'background/name', value: file, level }) });
        if (!response.ok) throw new Error(`state failed: ${response.status} ${await response.text()}`);
    }, { level, file });
}

/**
 * Moves the page's top level handle to a level its slider offers.
 * @param {import('@playwright/test').Page} page
 * @param {string} level
 */
async function topHandleAt(page, level) {
    const levels = await backgroundsPage(page).locator('.settings_level_label').evaluateAll(labels => labels.map(label => label.getAttribute('data-level')));
    const position = levels.indexOf(level);
    expect(position, `${level} among ${levels}`).not.toBe(-1);
    await backgroundsPage(page).locator('.settings_level_to').evaluate((input, value) => {
        /** @type {HTMLInputElement} */ (input).value = String(value);
        input.dispatchEvent(new Event('change', { bubbles: true }));
    }, position);
    await expect(backgroundsPage(page).locator('.settings_level_to')).toHaveValue(String(position));
    await expect(backgroundsPage(page).locator(`.settings_level_label[data-level="${level}"]`)).toHaveClass(/settings_level_in_range/);
}

test.describe('backgrounds', () => {
    test.beforeEach(testSetup.awaitST);

    test('shows a picked background in other windows and after a reload', async ({ page }) => {
        await openPage(page);
        const file = await anotherBackground(page);
        await systemThumb(page, file).click();
        await expect(systemThumb(page, file)).toHaveClass(/selected-background/);
        await expect.poll(() => currentBackground(page)).toContain(`backgrounds/${file}`);

        const other = await page.context().newPage();
        await testSetup.awaitST({ page: other });
        await expect.poll(() => currentBackground(other)).toContain(`backgrounds/${file}`);

        const next = await anotherBackground(page);
        await systemThumb(page, next).click();
        await expect.poll(() => currentBackground(other), { timeout: 10000 }).toContain(`backgrounds/${next}`);
        await other.close();

        await page.reload();
        await testSetup.awaitST({ page });
        await expect(backgroundsPage(page)).toBeVisible();
        await expect.poll(() => currentBackground(page)).toContain(`backgrounds/${next}`);
    });

    test('is one tab wherever it is opened from, acting on the chat tab the user was in last', async ({ page }) => {
        await openNewChat(page, 'Backdrop');
        await openPage(page);
        const pageTab = tabs(page).filter({ hasText: /^Backgrounds$/ });
        await expect(pageTab).toHaveAttribute('aria-selected', 'true');
        await expect(backgroundsPage(page).locator('.settings_chat_target select option:checked')).toContainText('Backdrop');

        await tabs(page).first().click();
        await expect(tabs(page).first()).toHaveAttribute('aria-selected', 'true');
        await openPage(page);
        await expect(tabs(page).filter({ hasText: 'Backgrounds' })).toHaveCount(1);
        await expect(pageTab).toHaveAttribute('aria-selected', 'true');
        await expect(backgroundsPage(page).locator('.settings_chat_target select option:checked')).toContainText('Backdrop');
    });

    test('the window background is the one the active tab resolves', async ({ page }) => {
        await openPage(page);
        const own = await anotherBackground(page);
        await systemThumb(page, own).click();
        const chats = await anotherBackground(page, [own]);

        await openNewChat(page, 'Scenery');
        await stateBackground(page, 'chat', chats);
        await page.reload();
        await testSetup.awaitST({ page });
        await expect.poll(() => currentBackground(page)).toContain(`backgrounds/${chats}`);

        await newTab(page);
        await expect.poll(() => currentBackground(page)).toContain(`backgrounds/${own}`);

        await tabs(page).filter({ hasText: 'Scenery' }).click();
        await expect(tabs(page).filter({ hasText: 'Scenery' })).toHaveAttribute('aria-selected', 'true');
        await openPage(page);
        await expect.poll(() => currentBackground(page)).toContain(`backgrounds/${chats}`);
        // The page reads within its range, which reaches the chat's statement only at the chat level.
        await expect(systemThumb(page, own)).toHaveClass(/selected-background/);
    });

    test('a chat statement is shown and taken back at the chat level', async ({ page }) => {
        await openPage(page);
        const own = await anotherBackground(page);
        await systemThumb(page, own).click();
        await expect(systemThumb(page, own)).toHaveClass(/selected-background/);
        const chats = await anotherBackground(page, [own]);

        await openNewChat(page, 'Backstage');
        await stateBackground(page, 'chat', chats);
        const chatTab = tabs(page).filter({ hasText: 'Backstage' }).first();
        await chatTab.click();
        await expect(chatTab).toHaveAttribute('aria-selected', 'true');
        await openPage(page);
        await expect(backgroundsPage(page).locator('.bg_unset')).toBeVisible();
        await expect(systemThumb(page, own)).toHaveClass(/selected-background/);
        await topHandleAt(page, 'chat');
        await expect(systemThumb(page, chats)).toHaveClass(/selected-background/);
        await expect.poll(() => currentBackground(page)).toContain(`backgrounds/${chats}`);

        const picked = await anotherBackground(page, [own, chats]);
        await systemThumb(page, picked).click();
        await expect(systemThumb(page, picked)).toHaveClass(/selected-background/);
        await expect.poll(() => currentBackground(page)).toContain(`backgrounds/${picked}`);

        await backgroundsPage(page).locator('.bg_unset').click();
        await expect(systemThumb(page, own)).toHaveClass(/selected-background/);
        await expect(backgroundsPage(page).locator('.bg_unset')).toBeHidden();
        await expect.poll(() => currentBackground(page)).toContain(`backgrounds/${own}`);
        await page.reload();
        await testSetup.awaitST({ page });
        await chatTab.click();
        await expect.poll(() => currentBackground(page)).toContain(`backgrounds/${own}`);
    });

    test('a pick lands at the level the top handle is on', async ({ page }) => {
        await openPage(page);
        const own = await anotherBackground(page);
        await systemThumb(page, own).click();
        await expect.poll(() => currentBackground(page)).toContain(`backgrounds/${own}`);

        await openNewChat(page, 'Stage');
        const chatTab = tabs(page).filter({ hasText: 'Stage' }).first();
        await chatTab.click();
        await expect(chatTab).toHaveAttribute('aria-selected', 'true');
        await openPage(page);
        await topHandleAt(page, 'character');
        const characters = await anotherBackground(page, [own]);
        await systemThumb(page, characters).click();
        await expect(systemThumb(page, characters)).toHaveClass(/selected-background/);
        await expect.poll(() => currentBackground(page)).toContain(`backgrounds/${characters}`);

        await newTab(page);
        await expect.poll(() => currentBackground(page)).toContain(`backgrounds/${own}`);

        await chatTab.click();
        await expect.poll(() => currentBackground(page)).toContain(`backgrounds/${characters}`);
        await openPage(page);
        await topHandleAt(page, 'user');
        await expect(systemThumb(page, own)).toHaveClass(/selected-background/);
        const users = await anotherBackground(page, [own, characters]);
        await systemThumb(page, users).click();
        await expect(systemThumb(page, users)).toHaveClass(/selected-background/);
        await chatTab.click();
        await expect.poll(() => currentBackground(page)).toContain(`backgrounds/${characters}`);
        await tabs(page).filter({ hasText: 'New tab' }).click();
        await expect.poll(() => currentBackground(page)).toContain(`backgrounds/${users}`);
    });

    test('keeps its level range as its own, and picks nothing at the defaults', async ({ page }) => {
        await openPage(page);
        const to = backgroundsPage(page).locator('.settings_level_to');
        await expect(backgroundsPage(page).locator('.settings_level_label[data-level="user"]')).toBeVisible();
        const user = (await backgroundsPage(page).locator('.settings_level_label').evaluateAll(labels => labels.map(label => label.getAttribute('data-level')))).indexOf('user');
        await expect(to).toHaveValue(String(user));
        await to.evaluate(input => {
            /** @type {HTMLInputElement} */ (input).value = '0';
            input.dispatchEvent(new Event('change', { bubbles: true }));
        });
        await expect(backgroundsPage(page).locator('.settings_level_label[data-level="user"]')).not.toHaveClass(/settings_level_in_range/);
        await expect(page.locator('#settings_levels .settings_level_label[data-level="user"]')).toHaveClass(/settings_level_in_range/);

        const before = await currentBackground(page);
        const file = await anotherBackground(page);
        await systemThumb(page, file).click();
        await expect(backgroundsPage(page).locator('.bg_notice')).toBeVisible();
        expect(await currentBackground(page)).toBe(before);
    });

    test('lists the backgrounds put in a folder', async ({ page }) => {
        await openPage(page);
        const folder = 'E2E folder';
        await backgroundsPage(page).locator('.bg_add_folder_button').click();
        await dialog(page).locator('.popup-input').fill(folder);
        await dialog(page).locator('.popup-button-ok').click();
        const tile = backgroundsPage(page).locator('.bg_folder_tile', { hasText: folder });
        await expect(tile).toBeVisible();

        const file = await anotherBackground(page);
        await thumbAction(systemThumb(page, file), 'folder');
        await dialog(page).locator('label', { hasText: folder }).locator('input').check();
        await dialog(page).locator('.popup-button-ok').click();

        await tile.click();
        await expect(backgroundsPage(page).locator('.bg_current_folder_name')).toHaveText(folder);
        await expect(backgroundsPage(page).locator('.bg_menu_content .bg_example')).toHaveCount(1);
        await expect(systemThumb(page, file)).toBeVisible();
        await backgroundsPage(page).locator('.bg_back_to_folders').click();
        await expect(backgroundsPage(page).locator('.bg_menu_content .bg_example').nth(1)).toBeVisible();
    });

    test('lays every thumbnail out at the same size', async ({ page }) => {
        await openPage(page);
        const boxes = await backgroundsPage(page).locator('.bg_menu_content .bg_example').evaluateAll(els => els.map(el => el.getBoundingClientRect().toJSON()));
        for (const side of ['width', 'height']) {
            const lengths = boxes.map(box => box[side]);
            expect(Math.max(...lengths) - Math.min(...lengths), side).toBeLessThan(1);
        }
    });

    test('steps the thumbnail columns by a tile size that holds at another width', async ({ page }) => {
        await page.setViewportSize({ width: 390, height: 844 });
        await openPage(page);
        const list = backgroundsPage(page).locator('.bg_menu_content');
        const zoomIn = backgroundsPage(page).locator('.bg_thumb_zoom_in');
        const zoomOut = backgroundsPage(page).locator('.bg_thumb_zoom_out');
        const columns = () => list.evaluate(el => getComputedStyle(el).gridTemplateColumns.split(' ').length);
        await expect.poll(columns).toBeGreaterThan(1);
        for (let count = await columns(); count > 1; count--) {
            await zoomIn.click();
            await expect.poll(columns).toBe(count - 1);
        }
        await expect(zoomIn).toBeDisabled();
        await zoomOut.click();
        await expect.poll(columns).toBe(2);
        await zoomOut.click();
        await expect.poll(columns).toBe(3);
        await page.setViewportSize({ width: 1400, height: 900 });
        await expect.poll(columns).toBeGreaterThan(3);
    });

    test('uses the fitting from the server', async ({ page }) => {
        await openPage(page);
        const fitting = backgroundsPage(page).locator('.background_fitting');
        const current = await fitting.inputValue();
        const next = current === 'cover' ? 'contain' : 'cover';
        await fitting.selectOption(next);
        await expect(page.locator('#bg1')).toHaveClass(new RegExp(`\\b${next}\\b`));
        await page.reload();
        await testSetup.awaitST({ page });
        await expect(page.locator('#bg1')).toHaveClass(new RegExp(`\\b${next}\\b`));
    });
});
