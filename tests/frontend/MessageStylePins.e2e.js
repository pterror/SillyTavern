import { test, expect } from './fixtures.js';
import { testSetup, openCharactersPage } from './frontent-test-utils.js';
import { createCharacter } from './llamacpp-mock.js';

if (process.env.PLAYWRIGHT_CHROME_PATH) {
    test.use({ launchOptions: { executablePath: process.env.PLAYWRIGHT_CHROME_PATH } });
}

const FIRST = 'rgb(0, 0, 10)';
const OTHER = 'rgb(0, 10, 0)';
const GREETING = 'rgb(10, 0, 0)';

/**
 * Rerenders only the last `count` messages, through power_user.chat_truncation.
 * @param {import('@playwright/test').Page} page
 * @param {number} count
 */
async function renderLast(page, count) {
    await page.evaluate(async (count) => {
        const { power_user } = await import('/scripts/power-user.js');
        const { clearChat, printMessages } = await import('/script.js');
        power_user.chat_truncation = count;
        await clearChat();
        await printMessages();
    }, count);
    await expect(page.locator('#chat .mes')).toHaveCount(count);
}

/**
 * @param {import('@playwright/test').Page} page
 * @param {string} [within] selector of the element holding the probe spans
 * @returns {Promise<{ first: string, other: string, greeting: string }>} computed color of each probe, or 'missing'
 */
function probeColors(page, within = '#chat .mes.last_mes') {
    return page.evaluate((within) => {
        const color = (/** @type {string} */ name) => {
            const probe = document.querySelector(`${within} .custom-${name}`);
            return probe ? getComputedStyle(probe).color : 'missing';
        };
        return { first: color('pin-first'), other: color('pin-other'), greeting: color('pin-greeting') };
    }, within);
}

test.describe('message <style> pins', () => {
    test.beforeEach(async ({ page }) => {
        await testSetup.awaitST({ page });
        const avatar = await createCharacter(page, 'StylePins', `<span class="pin-greeting">Zero</span> <span class="pin-first">z</span> <style>.pin-greeting { color: ${GREETING}; }</style>`);
        await openCharactersPage(page);
        await page.evaluate(async (avatar) => {
            // @ts-ignore
            await stTest.context().getCharacters();
            const { selectCharacterByAvatar } = await import('/script.js');
            await selectCharacterByAvatar(avatar);
        }, avatar);
        await expect(page.locator('#chat .mes[mesid="0"]')).toHaveCount(1, { timeout: 10000 });
        await page.evaluate(async ({ first, other }) => {
            // @ts-ignore
            const context = stTest.context();
            await context.sendMessageAsUser(`First\n\n<style>.pin-first { color: ${first}; }</style>`);
            await context.addSwipe(1, `Other\n\n<style>.pin-other { color: ${other}; }</style>`);
            await context.sendMessageAsUser('Middle');
            await context.sendMessageAsUser('<span class="pin-first">f</span> <span class="pin-other">o</span> <span class="pin-greeting">g</span>');
        }, { first: FIRST, other: OTHER });
        await expect(page.locator('#chat .mes')).toHaveCount(4);
        await expect(page.locator('#chat .mes[mesid="1"] .mes_text')).toHaveText('First');
    });

    test('keeps the shown swipe\'s styles while its message is not rendered', async ({ page }) => {
        const shown = await probeColors(page);
        expect(shown.first).toBe(FIRST);
        expect(shown.greeting).toBe(GREETING);
        await renderLast(page, 2);
        await expect(page.locator('#chat .mes[mesid="1"]')).toHaveCount(0);
        const colors = await probeColors(page);
        expect(colors.first).toBe(FIRST);
        expect(colors.other).not.toBe(OTHER);
        expect(colors.greeting).toBe(GREETING);
    });

    test('applies a <style> inside a paragraph and keeps the paragraph text', async ({ page }) => {
        await expect(page.locator('#chat .mes[mesid="0"] .mes_text')).toHaveText('Zero z');
        expect((await probeColors(page, '#chat .mes[mesid="0"]')).greeting).toBe(GREETING);
    });

    test('removes the styles on deleteMessage', async ({ page }) => {
        await page.evaluate(async () => {
            const { deleteMessage } = await import('/script.js');
            await deleteMessage(1);
        });
        await expect(page.locator('#chat .mes')).toHaveCount(3);
        expect((await probeColors(page)).first).not.toBe(FIRST);
        await renderLast(page, 1);
        expect((await probeColors(page)).first).not.toBe(FIRST);
    });

    test('removes the styles when updateMessageBlock drops them from the text', async ({ page }) => {
        await renderLast(page, 2);
        expect((await probeColors(page)).first).toBe(FIRST);
        await page.evaluate(async () => {
            const { updateMessageBlock } = await import('/script.js');
            // @ts-ignore
            const { chat } = stTest.context();
            chat[1].mes = 'First';
            updateMessageBlock(1, chat[1]);
        });
        expect((await probeColors(page)).first).not.toBe(FIRST);
    });

    test('removes the styles when openCharacterChat opens another chat', async ({ page }) => {
        await renderLast(page, 2);
        const styles = () => page.evaluate(() => [...document.querySelectorAll('#chat style')].map(style => style.textContent).join('\n'));
        expect(await styles()).toContain('pin-first');
        await page.evaluate(async () => {
            // @ts-ignore
            await stTest.context().openCharacterChat('default_Seraphina.png');
        });
        await expect(page.locator('#chat .mes[mesid="0"]')).toHaveCount(1, { timeout: 10000 });
        expect(await styles()).not.toContain('pin-first');
    });
});
