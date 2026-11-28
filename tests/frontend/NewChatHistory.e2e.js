import { test, expect } from './fixtures.js';
import { testSetup, chatBox } from './frontent-test-utils.js';
import { startLlamaCpp, createCharacter, openCharacter, connectLlamaCpp } from './llamacpp-mock.js';

/** @param {import('@playwright/test').Page} page */
async function openChatList(page) {
    await page.locator('#options_button').click();
    await page.locator('#option_select_chat').click();
    await expect(page.locator('#select_chat_div .select_chat_block').first()).toBeVisible();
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

test.describe('starting a new chat', () => {
    /** @type {Awaited<ReturnType<typeof startLlamaCpp>>} */
    let mock;
    test.beforeEach(async () => {
        mock = await startLlamaCpp();
    });
    test.afterEach(async () => {
        await mock.close();
    });

    /** @type {{ title: string, startNewChat: (page: import('@playwright/test').Page) => Promise<void> }[]} */
    const ways = [
        {
            title: 'keeps the previous chat when started from the chat list',
            startNewChat: async (page) => {
                await openChatList(page);
                await page.locator('#newChatFromManageScreenButton').click();
            },
        },
        {
            title: 'keeps the previous chat when started through /newchat',
            startNewChat: async (page) => {
                await page.evaluate(async () => {
                    // @ts-ignore
                    await stTest.context().executeSlashCommandsWithOptions('/newchat');
                });
            },
        },
    ];
    for (const { title, startNewChat } of ways) {
        test(`${title}`, async ({ page }) => {
            await chatWithReply(page, mock.url);
            await startNewChat(page);
            await expect(page.locator('#chat .mes')).toHaveCount(1);

            await openChatList(page);
            const previous = page.locator('#select_chat_div .select_chat_block', { hasText: 'Mock reply 1' });
            await expect(previous).toHaveCount(1);
            await previous.click();
            await expect(page.locator('#chat .mes')).toHaveCount(3);
            await expect(page.locator('#chat .mes[mesid="1"] .mes_text')).toContainText('Hello there');
            await expect(page.locator('#chat .mes[mesid="2"] .mes_text')).toContainText('Mock reply 1');
        });
    }
});
