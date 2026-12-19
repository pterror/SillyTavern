import { test, expect } from './fixtures.js';
import { testSetup } from './frontent-test-utils.js';

test.describe('.mes_editor focus', () => {
    test.beforeEach(testSetup.awaitST);

    test('keeps #chat scrollTop while Enter grows the edited message', async ({ page }) => {
        await page.evaluate(async () => {
            // @ts-ignore
            const ctx = stTest.context();
            await ctx.openCharacterChat('default_Seraphina.png');
        });
        await expect(page.locator('#chat .mes[mesid="0"]')).toHaveCount(1, { timeout: 10000 });
        await page.evaluate(async () => {
            // @ts-ignore
            const ctx = stTest.context();
            for (let i = 0; i < 6; i++) await ctx.sendMessageAsUser(`filler ${i}\n\n`.repeat(8).trim());
        });
        const chat = page.locator('#chat');
        const firstMes = page.locator('#chat .mes[mesid="0"]');
        await firstMes.locator('.mes_edit').click();
        await expect(firstMes.locator('.cm-editor')).toBeVisible();
        await page.evaluate(() => {
            document.getElementById('chat').scrollTop = 0;
        });
        await firstMes.locator('.cm-content').click();
        await page.keyboard.press('Control+End');
        await page.evaluate(() => {
            document.getElementById('chat').scrollTop = 0;
        });
        const before = await chat.evaluate(el => el.scrollTop);
        for (let i = 0; i < 8; i++) await page.keyboard.press('Enter');
        await page.waitForTimeout(100);
        expect(await chat.evaluate(el => el.scrollTop)).toBe(before);
    });
});
