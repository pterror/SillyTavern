import { test, expect } from './fixtures.js';
import { awaitPowerUserSettingStored, chatBox, testSetup, openCharactersPage } from './frontent-test-utils.js';

const SERAPHINA = 'default_Seraphina.png';

/** @param {import('@playwright/test').Page} page */
const tabs = page => page.locator('#tab_strip .tab-strip > [role=tab]');

/** @param {import('@playwright/test').Page} page */
const launcher = page => page.locator('#tab_strip .layout-launcher .launcher');

/** @param {import('@playwright/test').Page} page */
const launcherRows = page => page.locator('#tab_strip .layout-launcher .recent-history-entry');

/** @param {import('@playwright/test').Page} page */
const newTab = page => page.locator('#tab_strip .tab-strip > .tab-strip-new').click();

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
    test('starts with one New tab showing the launcher and hiding #send_form', async ({ page }) => {
        await testSetup.awaitST({ page });
        await expect(tabs(page)).toHaveCount(1);
        await expect(tabs(page).first()).toHaveAttribute('aria-selected', 'true');
        await expect(tabs(page).first()).toContainText('New tab');
        await expect(launcher(page)).toBeVisible();
        await expect(page.locator('#send_form')).toBeHidden();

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
        const image = chatTab.locator('.tab-strip-avatar img');
        const row = launcherRows(page).filter({ hasText: 'hello' }).locator('.avatar img');
        const listed = await page.evaluate(async (avatar) => (await import('/script.js')).characterThumbnail(avatar), SERAPHINA);
        await expect(image).toHaveAttribute('src', listed);
        await expect(row).toHaveAttribute('src', listed);
        await expect(chatTab.locator('.fa-comments')).toHaveCount(0);
        await expect(tabs(page).nth(1).locator('.tab-strip-icon.fa-compass')).toHaveCount(1);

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

    test('shows .avatar_collage in a group chat tab', async ({ page }) => {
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
        await expect(tabs(page).first().locator('.tab-strip-avatar.avatar_collage.collage_1 img')).toHaveCount(1);
    });

    test('#tab_icons_only hides every .tab-strip-title, keeping title and accessible name', async ({ page }) => {
        await launcherWithAChat(page);
        await page.evaluate(async () => (await import('/scripts/new-ui-page.js')).newUi().recentHistory.open());
        await expect(tabs(page)).toHaveCount(3);
        const titles = tabs(page).locator('.tab-strip-title');
        await expect(titles.first()).toBeVisible();

        await page.locator('#tab_icons_only').evaluate(el => el.click());
        await awaitPowerUserSettingStored(page, 'tab_icons_only');
        for (const each of await titles.all()) await expect(each).toBeHidden();
        await expect(tabs(page).first().locator('.tab-strip-avatar img')).toBeVisible();
        await expect(page.getByRole('tab', { name: 'Seraphina', exact: true })).toHaveAttribute('title', 'Seraphina');
        await expect(page.getByRole('tab', { name: 'Recent history', exact: true })).toHaveCount(1);
        await expect(page.getByRole('tab', { name: 'New tab' })).toHaveCount(1);

        await testSetup.awaitST({ page });
        await expect(page.locator('#tab_icons_only')).toBeChecked();
        for (const each of await titles.all()) await expect(each).toBeHidden();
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

    test('shows the launcher after closing the last tab', async ({ page }) => {
        await testSetup.awaitST({ page });
        await openChat(page, SERAPHINA);
        await expect(tabs(page)).toHaveCount(1);
        await tabs(page).first().locator('.tab-strip-close').click();
        await expect(tabs(page)).toHaveCount(0);
        await expect(launcher(page)).toBeVisible();
        expect(await page.evaluate(() => {
            // @ts-ignore
            return stTest.context().characterId;
        })).toBeUndefined();
    });

    test('closes the tab and shows the launcher after deleteCharacter on the open character', async ({ page }) => {
        await testSetup.awaitST({ page });
        const avatar = await newCharacter(page, 'Doomed');
        await openChat(page, avatar);
        await expect(tabs(page).first()).toContainText('Doomed');
        await page.evaluate(async (avatar) => {
            const { deleteCharacter } = await import('/script.js');
            await deleteCharacter(avatar);
        }, avatar);
        await expect(tabs(page)).toHaveCount(0);
        await expect(launcher(page)).toBeVisible();
        await expect(page.locator('#send_form')).toBeHidden();
    });

    test('Close all tabs keeps pinned tabs', async ({ page }) => {
        await launcherWithAChat(page);
        await tabs(page).first().click({ button: 'right' });
        await page.getByRole('menuitem', { name: 'Pin tab' }).click();
        await expect(tabs(page).first().locator('.tab-strip-pin')).toHaveCount(1);
        await tabs(page).nth(1).click({ button: 'right' });
        await page.getByRole('menuitem', { name: 'Close all tabs' }).click();
        await expect(tabs(page)).toHaveCount(1);
        await expect(tabs(page).first()).toContainText('Seraphina');
    });

    test('opens the chat of a clicked .character_select row in the same tab', async ({ page }) => {
        await testSetup.awaitST({ page });
        await openCharactersPage(page);
        await page.locator(`.characters-page-rows .character_select[data-avatar="${SERAPHINA}"]`).click();
        await expect(tabs(page)).toHaveCount(1);
        await expect(tabs(page).first()).toHaveAttribute('aria-selected', 'true');
        await expect(page.locator('#chat .mes').first()).toBeVisible();
    });

    test('opens a clicked .character_select in a .preview tab; double-click on the tab removes .preview', async ({ page }) => {
        await testSetup.awaitST({ page });
        await openCharactersPage(page);
        await page.locator(`.characters-page-rows .character_select[data-avatar="${SERAPHINA}"]`).click();
        const chat = tabs(page).filter({ hasText: 'Seraphina' });
        await expect(chat).toHaveClass(/\bpreview\b/);
        await expect(chat.locator('.tab-strip-title')).toHaveCSS('font-style', 'italic');
        await chat.dblclick();
        await expect(chat).not.toHaveClass(/\bpreview\b/);
        await page.reload();
        await testSetup.awaitST({ page });
        await expect(tabs(page).filter({ hasText: 'Seraphina' })).not.toHaveClass(/\bpreview\b/);
    });

    test('typing in a .preview chat tab removes .preview; Control+click opens a tab without it', async ({ page }) => {
        await testSetup.awaitST({ page });
        await openCharactersPage(page);
        const row = page.locator(`.characters-page-rows .character_select[data-avatar="${SERAPHINA}"]`);
        await row.click();
        const chat = tabs(page).filter({ hasText: 'Seraphina' });
        await expect(chat).toHaveClass(/\bpreview\b/);
        await chatBox(page).click();
        await page.keyboard.type('hi');
        await expect(chat).not.toHaveClass(/\bpreview\b/);

        await chatBox(page).fill('');
        await page.locator('#tab_strip .tab-strip-tab.active .tab-strip-close').click();
        await expect(tabs(page).filter({ hasText: 'Seraphina' })).toHaveCount(0);
        await openCharactersPage(page);
        await row.click({ modifiers: ['Control'] });
        await expect(tabs(page).filter({ hasText: 'Seraphina' })).toHaveCount(1);
        await expect(tabs(page).filter({ hasText: 'Seraphina' })).not.toHaveClass(/\bpreview\b/);
    });

    test('opens a launcher row in place of the New tab', async ({ page }) => {
        await launcherWithAChat(page);
        await launcherRows(page).filter({ hasText: 'hello' }).locator('.select_chat_block_wrapper').click();
        await expect(tabs(page)).toHaveCount(1);
        await expect(tabs(page).first()).toHaveAttribute('aria-selected', 'true');
        await expect(page.locator('#chat .last_mes .mes_text')).toHaveText('hello');
    });
});

test.describe('launcher', () => {
    test('pins, renames and deletes a .recent-history-entry', async ({ page }) => {
        await launcherWithAChat(page);
        const row = () => launcherRows(page).filter({ hasText: 'hello' });

        await row().locator('.recent-history-pin').click();
        await expect(row()).toHaveClass(/recent-history-pinned/);
        await expect(row().locator('.recent-history-pin')).toHaveAttribute('aria-pressed', 'true');
        await expect(launcherRows(page).first()).toContainText('hello');

        await row().locator('.recent-history-rename').click();
        const dialog = page.locator('dialog[open].popup');
        await dialog.locator('input.popup-input').fill('Kept line');
        await dialog.locator('.popup-button-ok').click();
        await expect(row().locator('.recent-history-label')).toContainText('Kept line');

        await row().locator('.recent-history-pin').click();
        await expect(row()).not.toHaveClass(/recent-history-pinned/);

        await row().locator('.recent-history-delete').click();
        await page.locator('dialog[open].popup .popup-button-ok').click();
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
        await expect(launcherRows(page).first()).toHaveClass(/recent-history-pinned/);
        await expect(launcherRows(page).first()).toContainText('hello');
        await expect.poll(() => page.evaluate(() => localStorage.getItem('pinnedChats'))).toBeNull();
    });

    test('starts a new chat from .launcher-new-chat-picker search', async ({ page }) => {
        await testSetup.awaitST({ page });
        await page.locator('#tab_strip .layout-launcher .launcher-new-chat-kinds .menu_button').first().click();
        await page.locator('#tab_strip .layout-launcher .launcher-new-chat-picker input').fill('Sera');
        await page.locator('#tab_strip .layout-launcher .launcher-new-chat-found .menu_button', { hasText: 'Seraphina' }).click();
        await expect(tabs(page)).toHaveCount(1);
        await expect(tabs(page).first()).toHaveAttribute('aria-selected', 'true');
        await expect(page.locator('#chat .mes .name_text').first()).toHaveText('Seraphina');
    });
});

test.describe('areas', () => {
    /**
     * Clicks menu item `name` in the context menu of `tab`.
     * @param {import('@playwright/test').Page} page
     * @param {import('@playwright/test').Locator} tab
     * @param {string} name
     */
    const fromMenu = async (page, tab, name) => {
        // dispatchEvent, not click: a drawer the chat opened may cover a side area
        await tab.dispatchEvent('contextmenu', { button: 2 });
        await page.getByRole('menuitem', { name, exact: true }).click();
    };
    /** @param {import('@playwright/test').Page} page */
    const openHistory = page => page.evaluate(async () => (await import('/scripts/new-ui-page.js')).newUi().recentHistory.open());

    test('Move to the right area draws #layout_right beside a narrower #sheld and persists across reload', async ({ page }) => {
        await launcherWithAChat(page);
        await openHistory(page);
        const history = tabs(page).filter({ hasText: 'Recent history' });
        await expect(history).toHaveCount(1);
        const before = await page.locator('#sheld').boundingBox();
        await fromMenu(page, history, 'Move to the right area');

        const right = page.locator('#layout_right .tab-strip > [role=tab]');
        await expect(right).toHaveCount(1);
        await expect(right.first()).toContainText('Recent history');
        await expect(tabs(page)).toHaveCount(2);
        await expect(page.locator('#layout_right .page-tab[data-page]:not([hidden])')).toBeVisible();
        const after = await page.locator('#sheld').boundingBox();
        const side = await page.locator('#layout_right').boundingBox();
        expect(after.width).toBeLessThan(before.width);
        expect(Math.round(after.x + after.width)).toBeLessThanOrEqual(Math.round(side.x) + 1);

        await testSetup.awaitST({ page });
        await expect(page.locator('#layout_right .tab-strip > [role=tab]')).toHaveCount(1);
        await expect(tabs(page)).toHaveCount(2);

        await fromMenu(page, page.locator('#layout_right .tab-strip > [role=tab]').first(), 'Close tab');
        await expect(page.locator('#layout_right .tab-strip')).toHaveCount(0);
        expect((await page.locator('#sheld').boundingBox()).width).toBeCloseTo(before.width, 0);
    });

    test('Split right adds a .layout-group holding #chat_tab; dragging it back closes the empty group', async ({ page }) => {
        await launcherWithAChat(page);
        const chat = tabs(page).first();
        await fromMenu(page, chat, 'Split right');
        await expect(page.locator('#tab_strip .layout-group')).toHaveCount(2);
        await expect(page.locator('#tab_strip .layout-split.row')).toHaveCount(1);
        const groups = page.locator('#tab_strip .layout-group');
        await expect(groups.nth(1).locator('#chat_tab')).toBeVisible();
        await expect(groups.nth(1).locator('#chat .last_mes .mes_text')).toHaveText('hello');
        await expect(groups.nth(0).locator('.layout-launcher')).toBeVisible();

        // Dragging the chat tab back empties the second group, which closes.
        await groups.nth(1).locator('.tab-strip > [role=tab]').first().dragTo(groups.nth(0).locator('.tab-strip'));
        await expect(page.locator('#tab_strip .layout-group')).toHaveCount(1);
        await expect(page.locator('#tab_strip .layout-group #chat_tab')).toBeVisible();
    });

    test('at 800px width draws one tab body and lists every area\'s tabs in #tab_list', async ({ page }) => {
        await launcherWithAChat(page);
        await openHistory(page);
        await fromMenu(page, tabs(page).filter({ hasText: 'Recent history' }), 'Move to the right area');
        await expect(page.locator('#layout_right .tab-strip > [role=tab]')).toHaveCount(1);
        await page.setViewportSize({ width: 800, height: 700 });
        await expect(page.locator('#layout_right .tab-strip')).toHaveCount(0);
        await expect(page.locator('.page-tab[data-page]:not([hidden])')).toBeVisible();
        await page.locator('.tab-list-toggle').click();
        await expect(page.locator('#tab_list .tab-list-item')).toHaveCount(3);
        await expect(page.locator('#tab_list .tab-list-area')).toHaveText(['Main area', 'Right area']);
        await page.locator('#tab_list .tab-list-item', { hasText: 'Seraphina' }).click();
        await expect(page.locator('#chat_tab')).toBeVisible();
        await expect(page.locator('.page-tab[data-page]:not([hidden])')).toHaveCount(0);
    });
});
