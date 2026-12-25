import { test, expect } from './fixtures.js';
import { beginWith, messagesIn, say, testSetup } from './frontent-test-utils.js';
import { connectLlamaCpp, createCharacter, startLlamaCpp } from './llamacpp-mock.js';

if (process.env.PLAYWRIGHT_CHROME_PATH) {
    test.use({ launchOptions: { executablePath: process.env.PLAYWRIGHT_CHROME_PATH } });
}

for (const streaming of [true, false]) {
    test(`stores and shows a reply with speaker labels and partial stop strings intact (${streaming ? 'streaming' : 'not streaming'})`, async ({ page }) => {
        const text = 'Tidy: Ahoy, what a colour. Then half ###E';
        const mock = await startLlamaCpp({ reply: () => text, pieceDelayMs: 5 });
        try {
            await testSetup.awaitST({ page });
            await connectLlamaCpp(page, mock.url, { streaming });
            // It is in the closed Advanced Formatting drawer, so set it through jQuery.
            await page.evaluate(() => window['$']('#custom_stopping_strings').val('["###END"]').trigger('input'));
            await beginWith(page, [await createCharacter(page, 'Tidy')]);
            await say(page, 'Say something.');
            await expect(messagesIn(page)).toHaveCount(3, { timeout: 30000 });
            await expect(messagesIn(page).last()).toContainText(text, { timeout: 30000 });

            await page.reload();
            await testSetup.awaitST({ page });
            await expect(messagesIn(page)).toHaveCount(3);
            await expect(messagesIn(page).last()).toContainText(text);
        } finally {
            await mock.close();
        }
    });
}
