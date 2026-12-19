import { test, expect } from './fixtures.js';
import { testSetup } from './frontent-test-utils.js';
import { connectLlamaCpp, startLlamaCpp } from './llamacpp-mock.js';

test('swipe: keeps the message and swipeState after /api/generation/generate fails', async ({ page }) => {
    const model = await startLlamaCpp();
    try {
        await testSetup.awaitST({ page });
        await page.evaluate(async () => {
            // @ts-ignore
            const context = stTest.context();
            await context.openCharacterChat('default_Seraphina.png');
            await context.sendMessageAsUser('hello');
            await context.sendAs({ name: 'Seraphina', text: 'first reply' });
            await context.goToSwipe(context.chat.length - 1, await context.addSwipe(context.chat.length - 1, 'second reply'));
        });
        await connectLlamaCpp(page, model.url);
        model.state.failCompletion = true;
        const last = () => page.evaluate(() => {
            // @ts-ignore
            const message = stTest.context().chat.at(-1);
            const place = stTest.context().siblingsOf(message);
            return { id: place.index, count: place.count, text: message.mes };
        });
        await expect.poll(last).toEqual({ id: 1, count: 2, text: 'second reply' });
        await page.keyboard.press('Escape');
        await page.evaluate(() => /** @type {HTMLElement} */ (document.activeElement)?.blur());

        const rejected = page.waitForResponse(response => response.url().endsWith('/api/generation/generate'));
        await page.keyboard.press('ArrowRight');
        await (await rejected).finished();
        await expect.poll(() => page.evaluate(async () => (await import('/script.js')).swipeState)).toBe('none');
        await expect.poll(last).toEqual({ id: 1, count: 2, text: 'second reply' });
        await expect(page.locator('#chat .last_mes .mes_text')).toHaveText('second reply');

        await page.keyboard.press('ArrowLeft');
        await expect.poll(last).toEqual({ id: 0, count: 2, text: 'first reply' });
        await expect(page.locator('#chat .last_mes .mes_text')).toHaveText('first reply');
        await expect.poll(() => page.evaluate(async () => (await import('/script.js')).swipeState)).toBe('none');
        await page.keyboard.press('ArrowRight');
        await expect.poll(last).toEqual({ id: 1, count: 2, text: 'second reply' });
    } finally {
        await model.close();
    }
});
