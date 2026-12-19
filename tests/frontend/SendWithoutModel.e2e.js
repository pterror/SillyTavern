import { test, expect } from './fixtures.js';
import { testSetup, chatBox } from './frontent-test-utils.js';
import { connectLlamaCpp, startLlamaCpp } from './llamacpp-mock.js';

test('send: stores the user message once when the completion fails', async ({ page }) => {
    const model = await startLlamaCpp();
    try {
        await testSetup.awaitST({ page });
        await page.evaluate(async () => {
            // @ts-ignore
            await stTest.context().openCharacterChat('default_Seraphina.png');
        });
        await expect(page.locator('#chat .mes[mesid="0"]')).toHaveCount(1, { timeout: 10000 });
        await connectLlamaCpp(page, model.url);
        model.state.failCompletion = true;
        const text = 'sent with no reply';
        await chatBox(page).click();
        await page.keyboard.type(text);
        const generate = page.waitForResponse(response => response.url().endsWith('/api/generation/generate'));
        await page.keyboard.press('Enter');
        await (await generate).finished();
        // @ts-ignore
        await expect.poll(() => page.evaluate(async () => (await import('/script.js')).userInputGenerateMutex.isBusy)).toBe(false);
        await expect(page.locator('.toast', { hasText: 'couldn\'t be saved' })).toHaveCount(0);

        await page.reload();
        await testSetup.awaitST({ page });
        await page.evaluate(async () => {
            // @ts-ignore
            await stTest.context().openCharacterChat('default_Seraphina.png');
        });
        await expect(page.locator('#chat .mes[mesid="0"]')).toHaveCount(1, { timeout: 10000 });
        // @ts-ignore
        await expect.poll(() => page.evaluate(t => stTest.context().chat.filter(m => m.mes === t && m.node_id).length, text)).toBe(1);
    } finally {
        await model.close();
    }
});

test('send: sends a message starting with "/" as text, not a slash command', async ({ page }) => {
    const model = await startLlamaCpp();
    try {
        await testSetup.awaitST({ page });
        await page.evaluate(async () => {
            // @ts-ignore
            await stTest.context().openCharacterChat('default_Seraphina.png');
        });
        await expect(page.locator('#chat .mes[mesid="0"]')).toHaveCount(1, { timeout: 10000 });
        await connectLlamaCpp(page, model.url);
        model.state.failCompletion = true;
        const text = '/echo not a command';
        await chatBox(page).click();
        await page.keyboard.type(text);
        const generate = page.waitForResponse(response => response.url().endsWith('/api/generation/generate'));
        await page.keyboard.press('Enter');
        await (await generate).finished();
        // @ts-ignore
        await expect.poll(() => page.evaluate(t => stTest.context().chat.filter(m => m.is_user && m.mes === t && m.node_id).length, text)).toBe(1);
        await expect(page.locator('#chat .mes.last_mes .mes_text')).toContainText(text);
    } finally {
        await model.close();
    }
});
