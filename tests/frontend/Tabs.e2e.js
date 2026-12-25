import { test, expect } from './fixtures.js';
import {
    awaitPowerUserSettingStored,
    chatBox,
    closeOf,
    currentTab,
    fromTabMenu,
    newTabButton,
    openCharactersPage,
    testSetup,
    topTabs,
    windowTabs,
} from './frontent-test-utils.js';

const SERAPHINA = 'default_Seraphina.png';

const tabs = windowTabs;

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
 * @param {import('@playwright/test').Page} page
 * @param {string} avatar
 */
async function openChat(page, avatar) {
    await page.evaluate(async (avatar) => {
        // @ts-ignore
        await stTest.context().openCharacterChat(avatar);
    }, avatar);
}

/**
 * @param {import('@playwright/test').Page} page
 * @param {string} name
 * @returns {Promise<string>} the new character's avatar
 */
async function newCharacter(page, name) {
    return page.evaluate(async (name) => {
        // @ts-ignore
        const context = stTest.context();
        const form = new FormData();
        form.set('ch_name', name);
        form.set('first_mes', `Hello from ${name}.`);
        const response = await fetch('/api/characters/create', { method: 'POST', headers: context.getRequestHeaders({ omitContentType: true }), body: form });
        if (!response.ok) throw new Error(`create failed: ${response.status}`);
        const avatar = await response.text();
        await context.getCharacters();
        return avatar;
    }, name);
}

/**
 * Opens Seraphina's chat, sends "hello", then opens and selects a New tab after it.
 * @param {import('@playwright/test').Page} page
 */
async function launcherWithAChat(page) {
    await testSetup.awaitST({ page });
    await openChat(page, SERAPHINA);
    await page.evaluate(async () => {
        // @ts-ignore
        await stTest.context().sendMessageAsUser('hello');
    });
    await expect(page.locator('#chat .last_mes .mes_text')).toHaveText('hello');
    await newTab(page);
    await expect(tabs(page).nth(1)).toHaveAttribute('aria-selected', 'true');
    await expect(launcherRows(page).filter({ hasText: 'hello' })).toHaveCount(1);
}

test.describe('tabs', () => {
    test('starts with one layout tab holding one group with the chat tab, with no top strip', async ({ page }) => {
        await testSetup.awaitST({ page });
        // The top strip shows once there is a second layout tab.
        await expect(topTabs(page)).toHaveCount(0);
        await expect(page.locator('#tab_strip .layout-grid > .layout-cell')).toHaveCount(1);
        await expect(tabs(page)).toHaveCount(1);
        await expect(tabs(page).first()).toHaveAttribute('aria-selected', 'true');
        await expect(tabs(page).first()).toContainText('New chat');

        await openChat(page, SERAPHINA);
        await expect(tabs(page)).toHaveCount(1);
        await expect(tabs(page).first()).toHaveAttribute('aria-selected', 'true');
        await expect(tabs(page).first()).toContainText('Seraphina');
        await expect(page.locator('#send_form')).toBeVisible();
        await expect(launcher(page)).toBeHidden();

        await newTab(page);
        await expect(tabs(page)).toHaveCount(2);
        await expect(tabs(page).nth(1)).toHaveAttribute('aria-selected', 'true');
        await expect(page.locator('#send_form')).toBeHidden();
        await expect(page.locator('#chat')).toBeHidden();
        await expect(launcher(page)).toBeVisible();
    });

    test('shows characterThumbnail in a chat tab and updates it after /api/characters/crop', async ({ page }) => {
        await launcherWithAChat(page);
        const chatTab = tabs(page).first();
        const image = chatTab.locator('[data-part=picture] img');
        const row = launcherRows(page).filter({ hasText: 'hello' }).locator('[data-kit=avatar] img');
        const listed = await page.evaluate(async (avatar) => (await import('/script.js')).characterThumbnail(avatar), SERAPHINA);
        await expect(image).toHaveAttribute('src', listed);
        await expect(row).toHaveAttribute('src', listed);
        await expect(chatTab.locator('[data-icon=chat]')).toHaveCount(0);
        await expect(tabs(page).nth(1).locator('[data-icon=start]')).toHaveCount(1);

        const status = await page.evaluate(async (avatar) => {
            // @ts-ignore
            const ctx = stTest.context();
            const response = await fetch('/api/characters/crop', { method: 'POST', headers: ctx.getRequestHeaders(), body: JSON.stringify({ avatar_url: avatar, crop: { x: 0, y: 0, width: 100, height: 150 } }) });
            return response.status;
        }, SERAPHINA);
        expect(status).toBe(200);
        await expect(image).toHaveAttribute('src', /\.0-0-100-150\.webp$/, { timeout: 10000 });
        await expect(row).toHaveAttribute('src', /\.0-0-100-150\.webp$/, { timeout: 10000 });
    });

    test('shows a group\'s collage in a group chat tab', async ({ page }) => {
        await testSetup.awaitST({ page });
        await page.evaluate(async (members) => {
            // @ts-ignore
            const ctx = stTest.context();
            const response = await fetch('/api/groups/create', { method: 'POST', headers: ctx.getRequestHeaders(), body: JSON.stringify({ name: 'Collage group', members }) });
            if (!response.ok) throw new Error(`group create failed: ${response.status}`);
            const { openGroupById } = await import('/scripts/group-chats.js');
            await openGroupById(String((await response.json()).id));
        }, [SERAPHINA]);
        await expect(tabs(page).first()).toContainText('Collage group');
        await expect(tabs(page).first().locator('[data-part=picture] [data-kit=avatar][data-collage="1"] img')).toHaveCount(1);
    });

    test('#tab_icons_only hides every tab title, keeping its tooltip and accessible name', async ({ page }) => {
        await launcherWithAChat(page);
        await page.evaluate(async () => (await import('/scripts/new-ui-page.js')).newUi().recentHistory.open());
        await expect(tabs(page)).toHaveCount(3);
        const titles = tabs(page).locator('[data-part=tab-label] > [data-part=title]');
        await expect(titles.first()).toBeVisible();

        await page.locator('#tab_icons_only').evaluate(el => el.click());
        await awaitPowerUserSettingStored(page, 'tab_icons_only');
        for (const each of await titles.all()) await expect.poll(async () => (await each.boundingBox())?.width ?? 0).toBeLessThanOrEqual(1);
        await expect(tabs(page).first().locator('[data-part=picture] img')).toBeVisible();
        await expect(page.getByRole('tab', { name: 'Seraphina', exact: true }).locator('[data-part=tooltip]')).toHaveText('Seraphina');
        await expect(page.getByRole('tab', { name: 'Recent history', exact: true })).toHaveCount(1);
        await expect(page.getByRole('tab', { name: 'New tab' })).toHaveCount(1);

        await testSetup.awaitST({ page });
        await expect(page.locator('#tab_icons_only')).toBeChecked();
        for (const each of await titles.all()) await expect.poll(async () => (await each.boundingBox())?.width ?? 0).toBeLessThanOrEqual(1);
    });

    test('restores tabs and the active tab after reload', async ({ page }) => {
        await testSetup.awaitST({ page });
        await openChat(page, SERAPHINA);
        await expect(tabs(page).first()).toContainText('Seraphina');
        await newTab(page);
        await expect(tabs(page).nth(1)).toHaveAttribute('aria-selected', 'true');

        await testSetup.awaitST({ page });
        await expect(tabs(page)).toHaveCount(2);
        await expect(tabs(page).nth(1)).toHaveAttribute('aria-selected', 'true');
        await expect(tabs(page).first()).toContainText('Seraphina');
        await tabs(page).first().click();
        await expect(page.locator('#chat .mes').first()).toBeVisible();
        await expect(page.locator('#chat .mes .name_text').first()).toHaveText('Seraphina');

        await testSetup.awaitST({ page });
        await expect(tabs(page).first()).toHaveAttribute('aria-selected', 'true');
        await expect(chatBox(page)).toBeVisible();
    });

    test('closing the chat tab leaves no chat open', async ({ page }) => {
        await testSetup.awaitST({ page });
        await openChat(page, SERAPHINA);
        await expect(tabs(page)).toHaveCount(1);
        await closeOf(tabs(page).first()).click();
        await expect(tabs(page).filter({ hasText: 'Seraphina' })).toHaveCount(0);
        expect(await page.evaluate(() => {
            // @ts-ignore
            return stTest.context().characterId;
        })).toBeUndefined();
    });

    test('closes the chat tab after deleteCharacter on the open character', async ({ page }) => {
        await testSetup.awaitST({ page });
        const avatar = await newCharacter(page, 'Doomed');
        await openChat(page, avatar);
        await expect(tabs(page).first()).toContainText('Doomed');
        await page.evaluate(async (avatar) => {
            const { deleteCharacter } = await import('/script.js');
            await deleteCharacter(avatar);
        }, avatar);
        await expect(tabs(page).filter({ hasText: 'Doomed' })).toHaveCount(0);
        await expect(page.locator('#send_form')).toBeHidden();
    });

    test('Close all tabs keeps pinned tabs', async ({ page }) => {
        await launcherWithAChat(page);
        await tabs(page).first().click({ button: 'right' });
        await page.locator('[data-kit=popover]').getByRole('button', { name: 'Pin tab' }).click();
        await expect(tabs(page).first().locator('[data-part=pinned]')).toHaveCount(1);
        await tabs(page).nth(1).click({ button: 'right' });
        await page.locator('[data-kit=popover]').getByRole('button', { name: 'Close all tabs' }).click();
        await expect(tabs(page)).toHaveCount(1);
        await expect(tabs(page).first()).toContainText('Seraphina');
    });

    test('Control+Shift+PageDown moves the focused tab right, and Delete closes it', async ({ page }) => {
        await launcherWithAChat(page);
        await newTab(page);
        await expect(tabs(page)).toHaveCount(3);
        await tabs(page).first().focus();
        await page.keyboard.press('Control+Shift+PageDown');
        await expect(tabs(page).nth(1)).toContainText('Seraphina');
        await expect(tabs(page).nth(1)).toBeFocused();
        await page.keyboard.press('Delete');
        await expect(tabs(page)).toHaveCount(2);
        await expect(tabs(page).filter({ hasText: 'Seraphina' })).toHaveCount(0);
    });

    test('opens the chat of a clicked .character_select row in the same tab', async ({ page }) => {
        await testSetup.awaitST({ page });
        await openCharactersPage(page);
        await page.locator(`.characters-page-rows .character_select[data-avatar="${SERAPHINA}"]`).click();
        await expect(tabs(page).filter({ hasText: 'Seraphina' })).toHaveCount(1);
        await expect(tabs(page).filter({ hasText: 'Seraphina' })).toHaveAttribute('aria-selected', 'true');
        await expect(page.locator('#chat .mes').first()).toBeVisible();
    });

    test('opens a clicked .character_select in a tentative tab; double-click on the tab keeps it', async ({ page }) => {
        await testSetup.awaitST({ page });
        await openCharactersPage(page);
        await page.locator(`.characters-page-rows .character_select[data-avatar="${SERAPHINA}"]`).click();
        const chat = tabs(page).filter({ hasText: 'Seraphina' });
        await expect(tentative(chat)).toHaveCount(1);
        await expect(tentative(chat).locator('[data-part=title]')).toHaveCSS('font-style', 'italic');
        await chat.dblclick();
        await expect(tentative(chat)).toHaveCount(0);
        await page.reload();
        await testSetup.awaitST({ page });
        await expect(tentative(tabs(page).filter({ hasText: 'Seraphina' }))).toHaveCount(0);
    });

    test('typing in a tentative chat tab keeps it; Control+click opens a kept tab', async ({ page }) => {
        await testSetup.awaitST({ page });
        await openCharactersPage(page);
        const row = page.locator(`.characters-page-rows .character_select[data-avatar="${SERAPHINA}"]`);
        await row.click();
        const chat = tabs(page).filter({ hasText: 'Seraphina' });
        await expect(tentative(chat)).toHaveCount(1);
        await chatBox(page).click();
        await page.keyboard.type('hi');
        await expect(tentative(chat)).toHaveCount(0);

        await chatBox(page).fill('');
        await closeOf(currentTab(page)).click();
        await expect(tabs(page).filter({ hasText: 'Seraphina' })).toHaveCount(0);
        await openCharactersPage(page);
        await row.click({ modifiers: ['Control'] });
        await expect(tabs(page).filter({ hasText: 'Seraphina' })).toHaveCount(1);
        await expect(tentative(tabs(page).filter({ hasText: 'Seraphina' }))).toHaveCount(0);
    });

    test('opens a launcher row in place of the New tab', async ({ page }) => {
        await launcherWithAChat(page);
        await launcherRows(page).filter({ hasText: 'hello' }).getByRole('gridcell').first().click();
        await expect(tabs(page)).toHaveCount(1);
        await expect(tabs(page).first()).toHaveAttribute('aria-selected', 'true');
        await expect(page.locator('#chat .last_mes .mes_text')).toHaveText('hello');
    });

    test('Control+click on a launcher row opens its chat in a tab that is kept, not a preview', async ({ page }) => {
        await launcherWithAChat(page);
        await expect(tentative(tabs(page).first())).toHaveCount(1);
        await launcherRows(page).filter({ hasText: 'hello' }).getByRole('gridcell').first().click({ modifiers: ['Control'] });
        await expect(tabs(page)).toHaveCount(1);
        await expect(tentative(tabs(page).first())).toHaveCount(0);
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
        await launcherWithAChat(page);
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
        const naming = page.getByRole('dialog', { name: 'Name this chat' });
        await naming.getByRole('textbox', { name: 'Name' }).fill('Kept line');
        await naming.getByRole('button', { name: 'Rename' }).click();
        await expect(row()).toContainText('Kept line');

        await act('Unpin');
        await expect(row()).not.toContainText('Pinned');

        await act('Delete');
        await page.getByRole('dialog', { name: 'Delete this chat?' }).getByRole('button', { name: 'Delete' }).click();
        await expect(row()).toHaveCount(0);
    });

    test('migrates localStorage pinnedChats and removes the key', async ({ page }) => {
        await launcherWithAChat(page);
        const nodeId = await page.evaluate(() => {
            // @ts-ignore
            const { chat } = stTest.context();
            return chat.at(-1).node_id;
        });
        await page.evaluate(({ nodeId, avatar }) => {
            localStorage.setItem('pinnedChats', JSON.stringify({ [`char_${avatar}_${nodeId}`]: { avatar, node_id: nodeId } }));
        }, { nodeId, avatar: SERAPHINA });
        await testSetup.awaitST({ page });
        await expect(launcherRows(page).first()).toContainText('Pinned');
        await expect(launcherRows(page).first()).toContainText('hello');
        await expect.poll(() => page.evaluate(() => localStorage.getItem('pinnedChats'))).toBeNull();
    });

    test('starts with a character from the launcher’s picker', async ({ page }) => {
        await testSetup.awaitST({ page });
        await newTab(page);
        await page
            .locator('#tab_strip .layout-launcher')
            .getByRole('combobox', { name: 'Start with a character…' })
            .fill('Sera');
        await page.getByRole('group', { name: 'Characters' }).getByRole('option', { name: 'Seraphina' }).click();
        await expect(tabs(page)).toHaveCount(1);
        await expect(tabs(page).first()).toHaveAttribute('aria-selected', 'true');
        await expect(page.locator('#chat .mes .name_text').first()).toHaveText('Seraphina');
    });
});

test.describe('layouts', () => {
    const fromMenu = fromTabMenu;
    const groups = (/** @type {import('@playwright/test').Page} */ page) => page.locator('#tab_strip .layout-grid .layout-group');

    test('Split right puts #chat_tab in a second grid cell; moving it back leaves that group empty, with the launcher', async ({ page }) => {
        await launcherWithAChat(page);
        await fromMenu(page, tabs(page).first(), 'Split right');
        await expect(page.locator('#tab_strip .layout-grid > .layout-cell')).toHaveCount(2);
        await expect(groups(page).nth(1).locator('#chat_tab')).toBeVisible();
        await expect(groups(page).nth(1).locator('#chat .last_mes .mes_text')).toHaveText('hello');
        await expect(groups(page).nth(0).locator('.layout-launcher')).toBeVisible();

        await fromMenu(page, groups(page).nth(1).getByRole('tab').first(), 'Move to group 1');
        await expect(groups(page)).toHaveCount(2);
        await expect(groups(page).nth(0).locator('#chat_tab')).toBeVisible();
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
        await expect(tabs(page).first()).toContainText('New chat');
    });

    test('#chat_tab is chat_width_max characters wide, centered in its group, and no wider than the group', async ({ page }) => {
        await page.setViewportSize({ width: 1400, height: 800 });
        await testSetup.awaitST({ page });
        const width = (/** @type {number} */ ch) => page.evaluate(ch => window['$']('#chat_width_max').val(ch).trigger('input'), ch);
        const boxes = () => page.evaluate(() => {
            const chat = document.getElementById('chat_tab').getBoundingClientRect();
            const group = document.getElementById('chat_tab').closest('.layout-group').getBoundingClientRect();
            return { width: chat.width, left: chat.left - group.left, right: group.right - chat.right, group: group.width };
        });
        await width(40);
        const narrow = await boxes();
        expect(narrow.width).toBeLessThan(narrow.group / 2);
        expect(Math.abs(narrow.left - narrow.right)).toBeLessThan(2);
        await width(500);
        await expect.poll(async () => (await boxes()).width).toBeCloseTo(narrow.group, 0);
    });

    test('at 800px width draws only the focused group', async ({ page }) => {
        await launcherWithAChat(page);
        await fromMenu(page, tabs(page).first(), 'Split right');
        await expect(groups(page)).toHaveCount(2);
        await page.setViewportSize({ width: 800, height: 700 });
        await expect(page.locator('#tab_strip .layout-group')).toHaveCount(1);
        await expect(page.locator('#tab_strip .layout-group #chat_tab')).toBeVisible();
    });
});
