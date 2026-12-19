import { test, expect } from './fixtures.js';
import { testSetup, chatBox } from './frontent-test-utils.js';
import { startLlamaCpp, createCharacter, openCharacter, connectLlamaCpp } from './llamacpp-mock.js';

test('swipe: sends chat box text typed while the swipe is pending', async ({ page }) => {
    test.setTimeout(90000);
    const mock = await startLlamaCpp({ reply: n => `Mock reply ${n}.` });
    try {
        await testSetup.awaitST({ page });
        const name = 'SwipeKeepsTypedText';
        const avatar = await createCharacter(page, name);
        await openCharacter(page, avatar);
        await connectLlamaCpp(page, mock.url);
        await page.evaluate(async (name) => {
            // @ts-ignore
            const context = stTest.context();
            context.textCompletionSettings.streaming = false;
            await (await import('/script.js')).saveSettings('textgenerationwebui_settings');
            await context.sendMessageAsUser('hello');
            await context.sendAs({ name, text: 'first reply' });
            await context.goToSwipe(context.chat.length - 1, await context.addSwipe(context.chat.length - 1, 'second reply'));
        }, name);
        await expect(page.locator('#chat .last_mes .mes_text')).toHaveText('second reply');

        // Holds /api/chats/message/select so the typing lands while the swipe is in flight, as over a slow connection
        let release = () => {};
        const released = new Promise(resolve => { release = () => resolve(undefined); });
        let held = false;
        await page.route('**/api/chats/message/select', async route => {
            held = true;
            await released;
            await route.continue();
        });

        await chatBox(page).click();
        await page.keyboard.press('ArrowLeft');
        await expect.poll(() => held).toBe(true);
        const typed = 'typed during the swipe';
        await page.keyboard.type(typed);
        const generate = page.waitForRequest('**/api/generation/generate');
        await page.keyboard.press('Enter');
        release();

        const sent = (await generate).postDataJSON();
        expect(sent.user_message?.mes).toBe(typed);
    } finally {
        await mock.close();
    }
});
