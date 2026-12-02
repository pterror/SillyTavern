import { test, expect } from './fixtures.js';
import { testSetup, openCharacterManagementDrawer } from './frontent-test-utils.js';
import { createCharacter } from './llamacpp-mock.js';

if (process.env.PLAYWRIGHT_CHROME_PATH) {
    test.use({ launchOptions: { executablePath: process.env.PLAYWRIGHT_CHROME_PATH } });
}

const FIRST = 'rgb(0, 0, 10)';
const OTHER = 'rgb(0, 10, 0)';

/**
 * Renders only the chat's last messages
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
 * @returns {Promise<{ first: string, other: string }>} the colors the probes in the last message are drawn with
 */
function probeColors(page) {
    return page.evaluate(() => {
        const color = (/** @type {string} */ name) => {
            const probe = document.querySelector(`#chat .mes.last_mes .custom-${name}`);
            return probe ? getComputedStyle(probe).color : 'missing';
        };
        return { first: color('pin-first'), other: color('pin-other') };
    });
}

test.describe('Message styles', () => {
    test.beforeEach(async ({ page }) => {
        await testSetup.awaitST({ page });
        const avatar = await createCharacter(page, 'StylePins');
        await openCharacterManagementDrawer(page);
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
            await context.sendMessageAsUser('<span class="pin-first">f</span> <span class="pin-other">o</span>');
        }, { first: FIRST, other: OTHER });
        await expect(page.locator('#chat .mes')).toHaveCount(4);
        await expect(page.locator('#chat .mes[mesid="1"] .mes_text')).toHaveText('First');
    });

    test('of the shown swipe stay applied while their message is not rendered', async ({ page }) => {
        expect((await probeColors(page)).first).toBe(FIRST);
        await renderLast(page, 2);
        await expect(page.locator('#chat .mes[mesid="1"]')).toHaveCount(0);
        const colors = await probeColors(page);
        expect(colors.first).toBe(FIRST);
        expect(colors.other).not.toBe(OTHER);
    });

    test('go away when their message is deleted', async ({ page }) => {
        await page.evaluate(async () => {
            const { deleteMessage } = await import('/script.js');
            await deleteMessage(1);
        });
        await expect(page.locator('#chat .mes')).toHaveCount(3);
        expect((await probeColors(page)).first).not.toBe(FIRST);
        await renderLast(page, 1);
        expect((await probeColors(page)).first).not.toBe(FIRST);
    });

    test('go away when an edit takes them out of their message', async ({ page }) => {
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

    test('go away when another chat is opened', async ({ page }) => {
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
