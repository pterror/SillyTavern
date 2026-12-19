import { test, expect } from './fixtures.js';
import { testSetup, chatBox } from './frontent-test-utils.js';
import { startLlamaCpp, createCharacter, openCharacter, connectLlamaCpp } from './llamacpp-mock.js';

/** @param {import('@playwright/test').Page} page */
async function openChatList(page) {
    await page.locator('#options_button').click();
    await page.locator('.commandMenu [role=menuitem]', { hasText: 'Bookmarks' }).click();
    await expect(page.locator('#select_chat_popup')).toBeVisible();
}

/**
 * @param {import('@playwright/test').Page} page
 * @param {string} url
 */
async function chatWithReply(page, url) {
    await testSetup.awaitST({ page });
    const avatar = await createCharacter(page, 'Keep', 'Greeting');
    await openCharacter(page, avatar);
    await connectLlamaCpp(page, url);
    await chatBox(page).fill('Hello there');
    await page.locator('#send_but').click();
    await expect(page.locator('#chat .mes[mesid="2"] .mes_text')).toContainText('Mock reply 1', { timeout: 60000 });
    await expect(page.locator('#send_but')).toBeVisible();
}

test.describe('#select_chat_popup', () => {
    /** @type {Awaited<ReturnType<typeof startLlamaCpp>>} */
    let mock;
    test.beforeEach(async () => {
        mock = await startLlamaCpp();
    });
    test.afterEach(async () => {
        await mock.close();
    });

    test('lists a createNewBookmark bookmark and the previous chat after #newChatFromManageScreenButton', async ({ page }) => {
        await chatWithReply(page, mock.url);
        await openChatList(page);
        await expect(page.locator('#select_chat_div')).toHaveText('No bookmarks yet.');
        await page.locator('#select_chat_cross').click();

        await page.evaluate(async () => {
            const { createNewBookmark } = await import('/scripts/bookmarks.js');
            await createNewBookmark(2, { forceName: 'Saved reply' });
        });
        await openChatList(page);
        await expect(page.locator('#select_chat_div .select_chat_block')).toContainText('Saved reply');
        await page.locator('#newChatFromManageScreenButton').click();
        await expect(page.locator('#chat .mes')).toHaveCount(1);

        await openChatList(page);
        const previous = page.locator('#select_chat_div .select_chat_block', { hasText: 'Mock reply 1' });
        await expect(previous).toHaveCount(1);
        await previous.click();
        await expect(page.locator('#select_chat_popup')).toBeHidden();
        await expect(page.locator('#chat .mes')).toHaveCount(3);
        await expect(page.locator('#chat .mes[mesid="1"] .mes_text')).toContainText('Hello there');
        await expect(page.locator('#chat .mes[mesid="2"] .mes_text')).toContainText('Mock reply 1');
    });

    test('opens a bookmark created in a group chat', async ({ page }) => {
        await chatWithReply(page, mock.url);
        await page.locator('#options_button').click();
        await page.locator('.commandMenu [role=menuitem]', { hasText: 'Convert to group' }).click();
        await page.getByRole('dialog').getByRole('button', { name: 'Yes', exact: true }).click();
        await expect.poll(() => page.evaluate(async () => {
            const { openChatOwner } = await import('/script.js');
            const owner = openChatOwner();
            return owner !== null && 'group_id' in owner;
        })).toBe(true);
        await expect(page.locator('#chat .mes[mesid="2"] .mes_text')).toContainText('Mock reply 1');
        await page.evaluate(async () => {
            const { createNewBookmark } = await import('/scripts/bookmarks.js');
            await createNewBookmark(1, { forceName: 'Group bookmark' });
        });
        await openChatList(page);
        await page.locator('#select_chat_div .select_chat_block', { hasText: 'Group bookmark' }).click();
        await expect(page.locator('#select_chat_popup')).toBeHidden();
        await expect(page.locator('#chat .mes[mesid="1"] .mes_text')).toContainText('Hello there');
    });
});
