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

test.describe('removed Auto-fix Markdown setting', () => {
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
            if (!response.ok) throw new Error(`seeding the old setting failed: ${response.status}`);
        });
        expect(await storedAutoFix(page)).toEqual({ has: true, value: true });
        await page.reload();
        await testSetup.awaitST({ page });
        await awaitAppReady(page);
        await page.setViewportSize({ width: 1400, height: 900 });
    });

    test('reads as off and ignores writes', async ({ page }) => {
        const seen = await page.evaluate(async () => {
            const { power_user } = await import('/scripts/power-user.js');
            const context = window['stTest'].context();
            const afterLoad = power_user.auto_fix_generated_markdown;
            power_user.auto_fix_generated_markdown = true;
            Object.assign(power_user, { auto_fix_generated_markdown: true });
            return {
                afterLoad,
                afterWrite: power_user.auto_fix_generated_markdown,
                fromContext: context.powerUserSettings.auto_fix_generated_markdown,
                inKeys: Object.keys(power_user).includes('auto_fix_generated_markdown'),
                inJson: JSON.stringify(power_user).includes('auto_fix_generated_markdown'),
                inSpread: Object.hasOwn({ ...power_user }, 'auto_fix_generated_markdown'),
            };
        });
        expect(seen).toEqual({
            afterLoad: false,
            afterWrite: false,
            fromContext: false,
            inKeys: false,
            inJson: false,
            inSpread: false,
        });
        await expect(page.locator('#auto_fix_generated_markdown')).toHaveCount(0);
    });

    test('drops the key on the next real settings save', async ({ page }) => {
        expect(await storedAutoFix(page)).toEqual({ has: true, value: true });

        await page.evaluate(async () => {
            const { saveSettings } = await import('/script.js');
            await saveSettings();
        });
        expect(await storedAutoFix(page)).toEqual({ has: true, value: true });

        await page.evaluate(async () => {
            const { saveSettings } = await import('/script.js');
            const { power_user } = await import('/scripts/power-user.js');
            power_user.quick_continue = !power_user.quick_continue;
            await saveSettings();
        });
        expect(await storedAutoFix(page)).toEqual({ has: false, value: undefined });
    });

    test('keeps spaces around nested emphasis in messages', async ({ page }) => {
        const cleaned = await page.evaluate(async (text) => {
            const { newAssistantChat, cleanUpMessage } = await import('/script.js');
            await newAssistantChat({ temporary: true });
            const context = window['stTest'].context();
            for (const isUser of [false, true]) {
                const message = { name: isUser ? 'User' : 'Bot', is_user: isUser, is_system: false, send_date: new Date().toISOString(), mes: text, extra: {} };
                context.chat.push(message);
                context.addOneMessage(message);
            }
            return cleanUpMessage({ getMessage: text, isImpersonate: false, isContinue: false });
        }, NESTED);
        expect(cleaned).toBe(NESTED);

        const messages = page.locator('#chat .mes');
        for (const message of [messages.nth(-2), messages.last()]) {
            const em = message.locator('.mes_text em');
            await expect(em).toHaveCount(1);
            expect(await em.innerHTML()).toBe(NESTED_HTML);
        }
    });

});
