import { test, expect } from './fixtures.js';
import { testSetup, chatBox } from './frontent-test-utils.js';
import { startLlamaCpp, createCharacter, openCharacter, connectLlamaCpp } from './llamacpp-mock.js';

if (process.env.PLAYWRIGHT_CHROME_PATH) {
    test.use({ launchOptions: { executablePath: process.env.PLAYWRIGHT_CHROME_PATH } });
}

const WORDS = 60;
const REPLY = Array.from({ length: WORDS }, (_, i) => `word${i}`).join(' ');

/**
 * @param {import('@playwright/test').Page} page
 * @param {string} word
 * @returns {Promise<number | null>} the opacity the word is drawn with in the reply's text: its element's and every
 *   ancestor's up to `.mes_text`, multiplied; null when the text doesn't hold it
 */
function shownOpacity(page, word) {
    return page.evaluate((word) => {
        const text = document.querySelector('#chat .mes[mesid="2"] .mes_text');
        if (!text) return null;
        const walker = document.createTreeWalker(text, NodeFilter.SHOW_TEXT);
        for (let node = walker.nextNode(); node; node = walker.nextNode()) {
            if (!node.textContent?.includes(word)) continue;
            let opacity = 1;
            for (let at = node.parentElement; at && at !== text.parentElement; at = at.parentElement) {
                opacity *= Number(getComputedStyle(at).opacity);
            }
            return opacity;
        }
        return null;
    }, word);
}

test.describe('streamed reply', () => {
    test('text streamed in with fade-in on is shown while the reply streams, and the whole reply after', async ({ page }) => {
        const mock = await startLlamaCpp({ reply: () => REPLY, pieceDelayMs: 50 });
        let streaming = true;
        try {
            await testSetup.awaitST({ page });
            const avatar = await createCharacter(page, `Streamed-${Date.now()}-${Math.floor(Math.random() * 1e6)}`);
            await openCharacter(page, avatar);
            await connectLlamaCpp(page, mock.url);
            await page.evaluate(async () => {
                // @ts-ignore
                const context = stTest.context();
                context.textCompletionSettings.streaming = true;
                context.powerUserSettings.stream_fade_in = true;
                await (await import('/script.js')).saveSettings('textgenerationwebui_settings');
            });

            await chatBox(page).fill('Say sixty words.');
            await page.locator('#send_but').click();
            const done = page.locator('#send_but').waitFor({ state: 'visible', timeout: 30000 }).then(() => { streaming = false; });

            await expect(page.locator('#chat .mes[mesid="2"] .mes_text')).toContainText('word0', { timeout: 30000 });
            await expect.poll(async () => {
                const opacity = await shownOpacity(page, 'word0');
                return streaming ? opacity : 'the reply finished streaming first';
            }, { timeout: 2000, intervals: [50] }).toBe(1);
            expect(streaming).toBe(true);

            await done;
            await expect(page.locator('#chat .mes[mesid="2"] .mes_text')).toHaveText(REPLY);
            await expect.poll(() => shownOpacity(page, `word${WORDS - 1}`)).toBe(1);
        } finally {
            await mock.close();
        }
    });
});
