import { test, expect } from './fixtures.js';
import { testSetup, chatBox } from './frontent-test-utils.js';
import { createCharacter, openCharacter } from './llamacpp-mock.js';
import { startOpenAICompat, connectOpenAICompat } from './openai-mock.js';

if (process.env.PLAYWRIGHT_CHROME_PATH) {
    test.use({ launchOptions: { executablePath: process.env.PLAYWRIGHT_CHROME_PATH } });
}

const REPLY = 'More.';

// @ts-ignore
const storedReply = (/** @type {import('@playwright/test').Page} */ page) => page.evaluate(() => stTest.context().chat[2]?.mes);

const POSTFIXES = [
    { label: 'the default space', saved: {}, joiner: ' ' },
    { label: 'a newline', saved: { continue_postfix: '\n' }, joiner: '\n' },
];

for (const { label, saved, joiner } of POSTFIXES) {
    for (const streaming of [true, false]) {
        test(`a chat completion continue joins the reply and its continuation with ${label} (${streaming ? 'streamed' : 'not streamed'})`, async ({ page }) => {
            const mock = await startOpenAICompat({ reply: REPLY });
            try {
                await testSetup.awaitST({ page });
                const avatar = await createCharacter(page, `Postfix-${Date.now()}-${Math.floor(Math.random() * 1e6)}`);
                await openCharacter(page, avatar);
                await connectOpenAICompat(page, mock.url);
                await page.evaluate(async ({ streaming, saved }) => {
                    // @ts-ignore
                    Object.assign(stTest.context().chatCompletionSettings, { stream_openai: streaming, ...saved });
                    await (await import('/script.js')).saveSettings();
                }, { streaming, saved });
                const joined = REPLY + joiner + REPLY;

                await chatBox(page).fill('Hi.');
                await page.locator('#send_but').click();
                await expect(page.locator('#chat .mes[mesid="2"] .mes_text')).toHaveText(REPLY, { timeout: 30000 });
                await expect(page.locator('#send_but')).toBeVisible({ timeout: 30000 });

                // @ts-ignore
                expect(await page.evaluate(async () => String(await stTest.context().generate('continue')))).toBe(joined);
                expect(await storedReply(page)).toBe(joined);

                await page.reload();
                await testSetup.awaitST({ page });
                await openCharacter(page, avatar);
                await expect.poll(() => storedReply(page), { timeout: 10000 }).toBe(joined);
            } finally {
                await mock.close();
            }
        });
    }
}
