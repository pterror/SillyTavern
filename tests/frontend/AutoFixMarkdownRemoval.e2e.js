import { test, expect } from './fixtures.js';
import { testSetup } from './frontent-test-utils.js';

const NESTED = '*a **b** a*';
const NESTED_HTML = 'a <strong>b</strong> a';

/** @param {import('@playwright/test').Page} page */
async function awaitAppReady(page) {
    await page.evaluate(() => new Promise(resolve => {
        const { eventSource, eventTypes } = window['stTest'].context();
        eventSource.once(eventTypes.APP_READY, resolve);
    }));
}

/**
 * @param {import('@playwright/test').Page} page
 * @returns {Promise<{ has: boolean, value: unknown }>}
 */
async function storedAutoFix(page) {
    return page.evaluate(async () => {
        const headers = window['stTest'].context().getRequestHeaders();
        const response = await fetch('/api/settings/get', { method: 'POST', headers, body: '{}', cache: 'no-cache' });
        const powerUser = JSON.parse((await response.json()).settings).power_user ?? {};
        return { has: Object.hasOwn(powerUser, 'auto_fix_generated_markdown'), value: powerUser.auto_fix_generated_markdown };
    });
}

test.describe('power_user.auto_fix_generated_markdown removal', () => {
    test.beforeEach(testSetup.awaitST);

    test.beforeEach(async ({ page }) => {
        await awaitAppReady(page);
        await page.evaluate(async () => {
            const headers = window['stTest'].context().getRequestHeaders();
            const response = await fetch('/api/settings/save-partial', {
                method: 'POST',
                headers,
                body: JSON.stringify({ keys: { 'power_user.auto_fix_generated_markdown': true } }),
            });
            if (!response.ok) throw new Error(`save-partial failed: ${response.status}`);
        });
        expect(await storedAutoFix(page), 'save-partial drops the removed key').toEqual({ has: false, value: undefined });
        await page.reload();
        await testSetup.awaitST({ page });
        await awaitAppReady(page);
        await page.setViewportSize({ width: 1400, height: 900 });
    });

    test('renders nested emphasis in .mes_text with its spaces', async ({ page }) => {
        await page.evaluate(async (text) => {
            const context = window['stTest'].context();
            await context.openCharacterChat('default_Seraphina.png');
            for (const isUser of [false, true]) {
                const message = { name: isUser ? 'User' : 'Bot', is_user: isUser, is_system: false, send_date: new Date().toISOString(), mes: text, extra: {} };
                context.chat.push(message);
                context.addOneMessage(message);
            }
        }, NESTED);

        const messages = page.locator('#chat .mes');
        for (const message of [messages.nth(-2), messages.last()]) {
            const em = message.locator('.mes_text em');
            await expect(em).toHaveCount(1);
            expect(await em.innerHTML()).toBe(NESTED_HTML);
        }
    });

});
