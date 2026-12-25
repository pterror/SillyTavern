import { test, expect } from './fixtures.js';
import { beginWith, messagesIn, say, testSetup } from './frontent-test-utils.js';
import { connectLlamaCpp, createCharacter, startLlamaCpp } from './llamacpp-mock.js';

if (process.env.PLAYWRIGHT_CHROME_PATH) {
    test.use({ launchOptions: { executablePath: process.env.PLAYWRIGHT_CHROME_PATH } });
}

test('ends the prompt with the character name until #instruct_name_reply is unchecked', async ({ page }) => {
    const mock = await startLlamaCpp();
    try {
        await testSetup.awaitST({ page });
        await connectLlamaCpp(page, mock.url, { streaming: false });
        await beginWith(page, [await createCharacter(page, 'Unnamed')]);
        let replies = 0;
        const promptSent = async () => {
            await say(page, 'Go on.');
            await expect(messagesIn(page).last()).toContainText(`Mock reply ${++replies}.`, { timeout: 20000 });
            return String(mock.log.filter(entry => entry.url.startsWith('/completion')).at(-1)?.body.prompt);
        };
        expect(await promptSent()).toMatch(/\nUnnamed:$/);
        await page.locator('#advanced-formatting-button .drawer-toggle').click();
        await page.locator('#instruct_name_reply').uncheck();
        await page.locator('#advanced-formatting-button .drawer-toggle').click();
        expect(await promptSent()).not.toMatch(/Unnamed:$/);
    } finally {
        await mock.close();
    }
});
