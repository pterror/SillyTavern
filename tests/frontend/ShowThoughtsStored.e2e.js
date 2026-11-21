import { test, expect } from './fixtures.js';
import { testSetup, chatBox } from './frontent-test-utils.js';
import { createCharacter, openCharacter } from './llamacpp-mock.js';
import { startOpenAICompat, connectOpenAICompat } from './openai-mock.js';

if (process.env.PLAYWRIGHT_CHROME_PATH) {
    test.use({ launchOptions: { executablePath: process.env.PLAYWRIGHT_CHROME_PATH } });
}

const REASONING = 'Weighing the answer.';

const CASES = [
    { showThoughts: true, stored: REASONING },
    { showThoughts: false, stored: '' },
];

for (const { showThoughts, stored } of CASES) {
    for (const streaming of [true, false]) {
        test(`a chat completion reply's reasoning is ${showThoughts ? 'kept' : 'not kept'} with show_thoughts ${showThoughts} (${streaming ? 'streamed' : 'not streamed'})`, async ({ page }) => {
            const mock = await startOpenAICompat({ reply: 'An answer.', reasoning: REASONING });
            try {
                await testSetup.awaitST({ page });
                const avatar = await createCharacter(page, `Thoughts-${Date.now()}-${Math.floor(Math.random() * 1e6)}`);
                await openCharacter(page, avatar);
                await connectOpenAICompat(page, mock.url);
                await page.evaluate(async ({ streaming, showThoughts }) => {
                    // @ts-ignore
                    Object.assign(stTest.context().chatCompletionSettings, { stream_openai: streaming, show_thoughts: showThoughts });
                    await (await import('/script.js')).saveSettings();
                }, { streaming, showThoughts });

                await chatBox(page).fill('Hi.');
                await page.locator('#send_but').click();
                await expect(page.locator('#chat .mes[mesid="2"] .mes_text')).toHaveText('An answer.', { timeout: 30000 });
                await expect(page.locator('#send_but')).toBeVisible({ timeout: 30000 });

                await page.reload();
                await testSetup.awaitST({ page });
                await openCharacter(page, avatar);
                // @ts-ignore
                await expect.poll(() => page.evaluate(() => stTest.context().chat[2]?.mes), { timeout: 10000 }).toBe('An answer.');
                // @ts-ignore
                expect(await page.evaluate(() => stTest.context().chat[2].extra?.reasoning ?? '')).toBe(stored);
            } finally {
                await mock.close();
            }
        });
    }
}
