import { test, expect } from './fixtures.js';
import { testSetup } from './frontent-test-utils.js';
import { createCharacter } from './llamacpp-mock.js';
import { closeWorlds, makeWorld, worldsPane } from './worlds.js';

/**
 * @param {import('@playwright/test').Page} page
 * @param {string} label
 */
async function runFromChatMenu(page, label) {
    await page.locator('#options_button').click();
    await page.locator('.commandMenu [role=menuitem]', { hasText: label }).click();
}

/**
 * @param {import('@playwright/test').Page} page
 * @param {string} avatar
 */
async function openCharacter(page, avatar) {
    await page.evaluate(async (avatar) => {
        // @ts-ignore
        await stTest.context().getCharacters();
        const { selectCharacterByAvatar } = await import('/script.js');
        await selectCharacterByAvatar(avatar);
    }, avatar);
    await expect(page.locator('#chat .mes[mesid="0"]')).toHaveCount(1);
}

/** @param {import('@playwright/test').Page} page */
const chatWorld = page => page.evaluate(async () => (await import('/scripts/chat-state.js')).chat_metadata.world_info ?? null);

test.describe('#options_button chat commands', () => {
    test.beforeEach(testSetup.awaitST);

    test('Chat lore: sets chat_metadata.world_info, then opens that world', async ({ page }) => {
        const avatar = await createCharacter(page, 'Lorekeeper', 'Hello.');
        await makeWorld(page, 'Chat atlas');
        await closeWorlds(page);
        await openCharacter(page, avatar);

        await runFromChatMenu(page, 'Chat lore');
        const saved = page.waitForResponse(response => new URL(response.url()).pathname === '/api/chats/metadata' && response.ok());
        await page.locator('dialog[open] .chat_world_info_selector').selectOption('Chat atlas');
        await saved;
        await expect.poll(() => chatWorld(page)).toBe('Chat atlas');
        await page.keyboard.press('Escape');
        await expect(page.locator('dialog[open] .chat_world_info_selector')).toHaveCount(0);

        await testSetup.awaitST({ page });
        await openCharacter(page, avatar);
        await expect.poll(() => chatWorld(page)).toBe('Chat atlas');
        await runFromChatMenu(page, 'Chat lore');
        await expect(worldsPane(page).locator('h1.wb-landing-name')).toHaveText('Chat atlas');
    });

    test('Chat lore: sets nothing after another chat is opened', async ({ page }) => {
        const first = await createCharacter(page, 'Firstling', 'One.');
        const second = await createCharacter(page, 'Secondling', 'Two.');
        await makeWorld(page, 'Stray atlas');
        await closeWorlds(page);
        await openCharacter(page, first);
        await runFromChatMenu(page, 'Chat lore');
        await expect(page.locator('dialog[open] .chat_world_info_selector')).toBeVisible();
        await page.evaluate(async avatar => (await import('/script.js')).selectCharacterByAvatar(avatar), second);
        await expect(page.locator('#chat .mes[mesid="0"] .mes_text')).toContainText('Two.');
        await page.locator('dialog[open] .chat_world_info_selector').selectOption('Stray atlas');
        expect(await chatWorld(page)).toBeNull();
    });

    test('External media: stores the character override and resets it to global', async ({ page }) => {
        const avatar = await createCharacter(page, 'Mediaphile', 'Look.');
        await openCharacter(page, avatar);
        const allowed = () => page.evaluate(async () => (await import('/scripts/chats.js')).isExternalMediaAllowed());
        const before = await allowed();

        await runFromChatMenu(page, 'External media');
        const dialog = page.locator('dialog[open] .forbid_media_override');
        await expect(dialog.locator('#forbid_media_override_global')).toBeChecked();
        await dialog.locator(before ? 'label[for="forbid_media_override_forbidden"]' : 'label[for="forbid_media_override_allowed"]').click();
        await expect.poll(allowed).toBe(!before);
        await page.keyboard.press('Escape');

        await runFromChatMenu(page, 'External media');
        await expect(page.locator(before ? 'dialog[open] #forbid_media_override_forbidden' : 'dialog[open] #forbid_media_override_allowed')).toBeChecked();
        await page.locator('dialog[open] label[for="forbid_media_override_global"]').click();
        await expect.poll(allowed).toBe(before);
    });

    test('group chat: shows Bookmarks and Chat lore, hides Chat overrides and External media', async ({ page }) => {
        const avatar = await createCharacter(page, 'Member', 'Hi.');
        const id = await page.evaluate(async avatar => {
            const { getRequestHeaders } = await import('/scripts/request-headers.js');
            const response = await fetch('/api/groups/create', { method: 'POST', headers: getRequestHeaders(), body: JSON.stringify({ name: 'Menu group', members: [avatar] }) });
            if (!response.ok) throw new Error(`group create failed: ${response.status}`);
            return String((await response.json()).id);
        }, avatar);
        await page.evaluate(async id => (await import('/scripts/group-chats.js')).openGroupById(id), id);
        await expect.poll(() => page.evaluate(async () => (await import('/scripts/group-chats.js')).selected_group)).toBe(id);

        await page.locator('#options_button').click();
        const items = page.locator('.commandMenu [role=menuitem]');
        await expect(items.filter({ hasText: 'Bookmarks' })).toHaveCount(1);
        await expect(items.filter({ hasText: 'Chat lore' })).toHaveCount(1);
        await expect(items.filter({ hasText: 'Chat overrides' })).toHaveCount(0);
        await expect(items.filter({ hasText: 'External media' })).toHaveCount(0);
    });
});
