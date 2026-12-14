import { test, expect } from './fixtures.js';
import { awaitPowerUserSettingStored, chatBox, testSetup } from './frontent-test-utils.js';

const SERAPHINA = 'default_Seraphina.png';

/** @param {import('@playwright/test').Page} page */
const tabs = page => page.locator('#tab_strip [role=tab]');

/** @param {import('@playwright/test').Page} page */
const homeRows = page => page.locator('#home_tab .recent-history-entry');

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
 * Seraphina's chat with the user's "hello", and the window back on Home.
 * @param {import('@playwright/test').Page} page
 */
async function homeWithAChat(page) {
    await testSetup.awaitST({ page });
    await openChat(page, SERAPHINA);
    await page.evaluate(async () => {
        // @ts-ignore
        await stTest.context().sendMessageAsUser('hello');
    });
    await expect(page.locator('#chat .last_mes .mes_text')).toHaveText('hello');
    await tabs(page).first().click();
    await expect(homeRows(page).filter({ hasText: 'hello' })).toHaveCount(1);
}

test.describe('tabs', () => {
    test('Home is a first tab with no close button and no chat box', async ({ page }) => {
        await testSetup.awaitST({ page });
        await expect(tabs(page)).toHaveCount(1);
        await expect(tabs(page).first()).toHaveAttribute('aria-selected', 'true');
        await expect(tabs(page).first().locator('.tab-strip-close')).toHaveCount(0);
        await expect(page.locator('#home_tab .home-tab')).toBeVisible();
        await expect(page.locator('#send_form')).toBeHidden();

        await openChat(page, SERAPHINA);
        await expect(tabs(page)).toHaveCount(2);
        await expect(tabs(page).nth(1)).toHaveAttribute('aria-selected', 'true');
        await expect(tabs(page).nth(1)).toContainText('Seraphina');
        await expect(page.locator('#send_form')).toBeVisible();
        await expect(page.locator('#home_tab .home-tab')).toBeHidden();

        await tabs(page).first().click();
        await expect(page.locator('#send_form')).toBeHidden();
        await expect(page.locator('#chat')).toBeHidden();
    });

    test('a chat tab shows its character\'s image in its icon\'s place, and the image\'s new crop', async ({ page }) => {
        await homeWithAChat(page);
        const chatTab = tabs(page).nth(1);
        const image = chatTab.locator('.tab-strip-avatar img');
        const row = homeRows(page).filter({ hasText: 'hello' }).locator('.avatar img');
        const listed = await page.evaluate(async (avatar) => (await import('/script.js')).characterThumbnail(avatar), SERAPHINA);
        await expect(image).toHaveAttribute('src', listed);
        await expect(row).toHaveAttribute('src', listed);
        await expect(chatTab.locator('.fa-comments')).toHaveCount(0);
        await expect(tabs(page).first().locator('.tab-strip-icon.fa-house')).toHaveCount(1);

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

    test('a group\'s chat tab shows its members\' collage', async ({ page }) => {
        await testSetup.awaitST({ page });
        await page.evaluate(async (members) => {
            // @ts-ignore
            const ctx = stTest.context();
            const response = await fetch('/api/groups/create', { method: 'POST', headers: ctx.getRequestHeaders(), body: JSON.stringify({ name: 'Collage group', members }) });
            if (!response.ok) throw new Error(`group create failed: ${response.status}`);
            const { openGroupById } = await import('/scripts/group-chats.js');
            await openGroupById(String((await response.json()).id));
        }, [SERAPHINA]);
        await expect(tabs(page).nth(1)).toContainText('Collage group');
        await expect(tabs(page).nth(1).locator('.tab-strip-avatar.avatar_collage.collage_1 img')).toHaveCount(1);
    });

    test('Tab Icons Only hides every tab name in the strip, keeping it as the tooltip and accessible name', async ({ page }) => {
        await homeWithAChat(page);
        await page.evaluate(async () => (await import('/scripts/new-ui-page.js')).newUi().recentHistory.open());
        await expect(tabs(page)).toHaveCount(3);
        const titles = tabs(page).locator('.tab-strip-title');
        await expect(titles.first()).toBeVisible();

        await page.locator('#tab_icons_only').evaluate(el => el.click());
        await awaitPowerUserSettingStored(page, 'tab_icons_only');
        for (const each of await titles.all()) await expect(each).toBeHidden();
        await expect(tabs(page).nth(1).locator('.tab-strip-avatar img')).toBeVisible();
        await expect(page.getByRole('tab', { name: 'Seraphina', exact: true })).toHaveAttribute('title', 'Seraphina');
        await expect(page.getByRole('tab', { name: 'Recent history', exact: true })).toHaveCount(1);
        await expect(page.getByRole('tab', { name: 'Home' })).toHaveCount(1);

        await testSetup.awaitST({ page });
        await expect(page.locator('#tab_icons_only')).toBeChecked();
        for (const each of await titles.all()) await expect(each).toBeHidden();
    });

    test('a reload restores the tabs and the active tab', async ({ page }) => {
        await testSetup.awaitST({ page });
        await openChat(page, SERAPHINA);
        await expect(tabs(page).nth(1)).toContainText('Seraphina');
        await tabs(page).first().click();
        await expect(tabs(page).first()).toHaveAttribute('aria-selected', 'true');

        await testSetup.awaitST({ page });
        await expect(tabs(page)).toHaveCount(2);
        await expect(tabs(page).first()).toHaveAttribute('aria-selected', 'true');
        await expect(tabs(page).nth(1)).toContainText('Seraphina');
        await tabs(page).nth(1).click();
        await expect(page.locator('#chat .mes').first()).toBeVisible();
        await expect(page.locator('#chat .mes .name_text').first()).toHaveText('Seraphina');

        await testSetup.awaitST({ page });
        await expect(tabs(page).nth(1)).toHaveAttribute('aria-selected', 'true');
        await expect(chatBox(page)).toBeVisible();
    });

    test('closing the chat tab lands on Home', async ({ page }) => {
        await testSetup.awaitST({ page });
        await openChat(page, SERAPHINA);
        await expect(tabs(page)).toHaveCount(2);
        await tabs(page).nth(1).locator('.tab-strip-close').click();
        await expect(tabs(page)).toHaveCount(1);
        await expect(tabs(page).first()).toHaveAttribute('aria-selected', 'true');
        expect(await page.evaluate(() => {
            // @ts-ignore
            return stTest.context().characterId;
        })).toBeUndefined();
    });

    test('deleting the open character lands on Home', async ({ page }) => {
        await testSetup.awaitST({ page });
        const avatar = await newCharacter(page, 'Doomed');
        await openChat(page, avatar);
        await expect(tabs(page).nth(1)).toContainText('Doomed');
        await page.evaluate(async (avatar) => {
            const { deleteCharacter } = await import('/script.js');
            await deleteCharacter(avatar);
        }, avatar);
        await expect(tabs(page)).toHaveCount(1);
        await expect(tabs(page).first()).toHaveAttribute('aria-selected', 'true');
        await expect(page.locator('#send_form')).toBeHidden();
    });

    /**
     * Opens the character list, fullscreen as it starts, and picks Seraphina in it.
     * @param {import('@playwright/test').Page} page
     * @param {(panel: import('@playwright/test').Locator) => Promise<void>} before what is done to the open list first
     * @returns {Promise<import('@playwright/test').Locator>} the list's panel
     */
    async function pickFromFullscreenList(page, before) {
        await testSetup.awaitST({ page });
        const panel = page.locator('#right-nav-panel');
        await page.locator('#rightNavDrawerIcon').click();
        await expect(panel).toHaveClass(/openDrawer/);
        await expect(panel).toHaveClass(/galleryFullscreen/);
        await before(panel);
        await panel.locator(`.character_select[data-avatar="${SERAPHINA}"]`).click();
        await expect(tabs(page).nth(1)).toHaveAttribute('aria-selected', 'true');
        return panel;
    }

    test('picking a character from the fullscreen list shows its chat', async ({ page }) => {
        const panel = await pickFromFullscreenList(page, async () => {});
        await expect(panel).not.toHaveClass(/openDrawer/);
        await expect(page.locator('#chat .mes').first()).toBeVisible();
    });

    test('picking a character from the pinned fullscreen list shows its chat', async ({ page }) => {
        const panel = await pickFromFullscreenList(page, async (panel) => {
            await page.locator('label[for="rm_button_panel_pin"]').click();
            await expect(panel).toHaveClass(/pinnedOpen/);
        });
        await expect(panel).not.toHaveClass(/openDrawer/);
        await expect(page.locator('#chat .mes').first()).toBeVisible();
    });

    test('opening an entry from Home shows it in the chat tab', async ({ page }) => {
        await homeWithAChat(page);
        await homeRows(page).filter({ hasText: 'hello' }).locator('.select_chat_block_wrapper').click();
        await expect(tabs(page).nth(1)).toHaveAttribute('aria-selected', 'true');
        await expect(page.locator('#chat .last_mes .mes_text')).toHaveText('hello');
    });
});

test.describe('Home', () => {
    test('pins, renames and deletes a line', async ({ page }) => {
        await homeWithAChat(page);
        const row = () => homeRows(page).filter({ hasText: 'hello' });

        await row().locator('.recent-history-pin').click();
        await expect(row()).toHaveClass(/recent-history-pinned/);
        await expect(row().locator('.recent-history-pin')).toHaveAttribute('aria-pressed', 'true');
        await expect(homeRows(page).first()).toContainText('hello');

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

    test('takes the pins the page kept', async ({ page }) => {
        await homeWithAChat(page);
        const nodeId = await page.evaluate(() => {
            // @ts-ignore
            const { chat } = stTest.context();
            return chat.at(-1).node_id;
        });
        await page.evaluate(({ nodeId, avatar }) => {
            localStorage.setItem('pinnedChats', JSON.stringify({ [`char_${avatar}_${nodeId}`]: { avatar, node_id: nodeId } }));
        }, { nodeId, avatar: SERAPHINA });
        await testSetup.awaitST({ page });
        await tabs(page).first().click();
        await expect(homeRows(page).first()).toHaveClass(/recent-history-pinned/);
        await expect(homeRows(page).first()).toContainText('hello');
        await expect.poll(() => page.evaluate(() => localStorage.getItem('pinnedChats'))).toBeNull();
    });

    test('starts a new chat with a character it finds', async ({ page }) => {
        await testSetup.awaitST({ page });
        await page.locator('#home_tab .home-new-chat-kinds .menu_button').first().click();
        await page.locator('#home_tab .home-new-chat-picker input').fill('Sera');
        await page.locator('#home_tab .home-new-chat-found .menu_button', { hasText: 'Seraphina' }).click();
        await expect(tabs(page)).toHaveCount(2);
        await expect(tabs(page).nth(1)).toHaveAttribute('aria-selected', 'true');
        await expect(page.locator('#chat .mes .name_text').first()).toHaveText('Seraphina');
    });
});
