import { test, expect } from './fixtures.js';
import { testSetup, openCharacterManagementDrawer, openInfoTab } from './frontent-test-utils.js';
import { createCharacter } from './llamacpp-mock.js';

if (process.env.PLAYWRIGHT_CHROME_PATH) {
    test.use({ launchOptions: { executablePath: process.env.PLAYWRIGHT_CHROME_PATH } });
}

const FIRST = 'rgb(0, 0, 10)';
const OTHER = 'rgb(0, 10, 0)';
const GREETING = 'rgb(10, 0, 0)';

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
 * @param {string} [within] where the probes are
 * @returns {Promise<{ first: string, other: string, greeting: string }>} the colors the probes are drawn with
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

const PREVIEW = '.field_preview[data-for="greeting_field"]';

test.describe('Message styles', () => {
    test.beforeEach(async ({ page }) => {
        await testSetup.awaitST({ page });
        const avatar = await createCharacter(page, 'StylePins', `<span class="pin-greeting">Zero</span> <span class="pin-first">z</span> <style>.pin-greeting { color: ${GREETING}; }</style>`);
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
            await context.sendMessageAsUser('<span class="pin-first">f</span> <span class="pin-other">o</span> <span class="pin-greeting">g</span>');
        }, { first: FIRST, other: OTHER });
        await expect(page.locator('#chat .mes')).toHaveCount(4);
        await expect(page.locator('#chat .mes[mesid="1"] .mes_text')).toHaveText('First');
    });

    test('of the shown swipe stay applied while their message is not rendered', async ({ page }) => {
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

    test('written inside a line apply, and the line is drawn around them', async ({ page }) => {
        await expect(page.locator('#chat .mes[mesid="0"] .mes_text')).toHaveText('Zero z');
        expect((await probeColors(page, '#chat .mes[mesid="0"]')).greeting).toBe(GREETING);
    });

    test('of a greeting previewed in the character editor apply only in the preview', async ({ page }) => {
        await openInfoTab(page, 'greeting');
        await expect(page.locator(`${PREVIEW} style`)).toHaveCount(1);
        const preview = await probeColors(page, PREVIEW);
        expect(preview.greeting).toBe(GREETING);
        expect(preview.first).not.toBe(FIRST);
        await page.evaluate(async () => {
            const { deleteMessage } = await import('/script.js');
            await deleteMessage(0);
        });
        await expect(page.locator('#chat .mes')).toHaveCount(3);
        await expect(page.locator(`${PREVIEW} style`)).toHaveCount(1);
        expect((await probeColors(page)).greeting).not.toBe(GREETING);
        expect((await probeColors(page, PREVIEW)).greeting).toBe(GREETING);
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
