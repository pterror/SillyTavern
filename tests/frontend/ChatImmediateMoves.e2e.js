import { test, expect } from './fixtures.js';
import { testSetup, chatBox } from './frontent-test-utils.js';
import { startLlamaCpp, createCharacter, openCharacter, connectLlamaCpp } from './llamacpp-mock.js';

/**
 * Opens a new character's chat whose last reply has swipes "first reply" and "second reply", showing the second.
 * @param {import('@playwright/test').Page} page
 * @param {string} url llama.cpp mock URL
 * @returns {Promise<{ avatar: string, name: string, first: string, second: string }>}
 */
async function twoSwipes(page, url) {
    await testSetup.awaitST({ page });
    const name = 'ChatMovesAtOnce';
    const avatar = await createCharacter(page, name);
    await openCharacter(page, avatar);
    await connectLlamaCpp(page, url);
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
    const [first, second] = await page.evaluate(async () => {
        // @ts-ignore
        const context = stTest.context();
        const response = await fetch('/api/chats/swipes', { method: 'POST', headers: context.getRequestHeaders(), body: JSON.stringify({ node_id: context.chat.at(-1).node_id }) });
        return (await response.json()).swipes.map((/** @type {any} */ a) => a.node_id);
    });
    return { avatar, name, first, second };
}

/**
 * Holds every request matching `pattern` until `respond` is called, simulating a slow connection.
 * @param {import('@playwright/test').Page} page
 * @param {string} pattern
 */
async function holdResponses(page, pattern) {
    const held = { arrived: false, respond: (/** @type {'continue' | 'reject'} */ _how) => {} };
    const responded = new Promise(resolve => { held.respond = resolve; });
    await page.route(pattern, async route => {
        held.arrived = true;
        const how = await responded;
        if (how === 'reject') await route.fulfill({ status: 500, contentType: 'application/json', body: '{"error":true}' });
        else await route.continue();
    });
    return held;
}

/** @param {import('@playwright/test').Page} page */
const swipeDone = page => expect.poll(() => page.evaluate(async () => (await import('/script.js')).swipeState === 'none' && !(await import('/scripts/node-navigation.js')).movesUnconfirmed())).toBe(true);

/** @param {import('@playwright/test').Page} page */
const boxText = page => page.evaluate(async () => (await import('/scripts/chat-box.js')).chatBoxText());

test.describe('immediate chat moves', () => {
    /** @type {Awaited<ReturnType<typeof startLlamaCpp>>} */
    let mock;
    test.beforeEach(async () => {
        mock = await startLlamaCpp({ reply: n => `Mock reply ${n}.` });
    });
    test.afterEach(async () => {
        await mock.close();
    });

    test('#send_but during a pending swipe sends the text typed at press time', async ({ page }) => {
        test.setTimeout(90000);
        await twoSwipes(page, mock.url);
        const held = await holdResponses(page, '**/api/chats/message/select');
        await chatBox(page).click();
        await page.keyboard.press('ArrowLeft');
        await expect.poll(() => held.arrived).toBe(true);
        await page.keyboard.type('pressed text');
        const generate = page.waitForRequest('**/api/generation/generate');
        await page.locator('#send_but').click();
        await expect(page.locator('#send_but')).toHaveClass(/send_queued/);
        await chatBox(page).click();
        await page.keyboard.type('typed after');
        held.respond('continue');

        expect((await generate).postDataJSON().user_message?.mes).toBe('pressed text');
        await expect(page.locator('#chat .last_mes .mes_text')).toContainText('Mock reply', { timeout: 30000 });
        expect(await boxText(page)).toBe('typed after');
    });

    test('ArrowLeft shows the swipe in the next frame, before /api/chats/message/select answers', async ({ page }) => {
        test.setTimeout(90000);
        await page.addInitScript(() => {
            // Capture phase, ahead of page listeners that may stop propagation.
            window.addEventListener('keydown', event => {
                // @ts-ignore
                if (event.key === 'ArrowLeft') window.leftPressedAt = performance.now();
            }, { capture: true });
        });
        const { avatar, first } = await twoSwipes(page, mock.url);
        await page.evaluate(async () => (await import('/script.js')).setAnimationDuration(0));
        await expect.poll(() => page.evaluate(async (avatar) => {
            const { nearSibling } = await import('/scripts/near-siblings.js');
            // @ts-ignore
            return nearSibling({ avatar_url: avatar }, stTest.context().chat.at(-1), 'before')?.[0]?.mes ?? null;
        }, avatar)).toBe('first reply');
        const held = await holdResponses(page, '**/api/chats/message/select');
        await chatBox(page).click();
        await page.evaluate(() => {
            // @ts-ignore
            window.swipeShown = new Promise(resolve => {
                let frames = 0;
                const look = () => {
                    // @ts-ignore
                    const pressed = window.leftPressedAt;
                    if (pressed !== undefined) {
                        frames++;
                        if (document.querySelector('#chat .last_mes .mes_text')?.textContent?.trim() === 'first reply') {
                            resolve({ frames, ms: performance.now() - pressed });
                            return;
                        }
                    }
                    requestAnimationFrame(look);
                };
                requestAnimationFrame(look);
            });
        });
        await page.keyboard.press('ArrowLeft');
        // @ts-ignore
        const shown = await page.evaluate(() => window.swipeShown);
        console.log(`swipe shown ${shown.ms.toFixed(1)}ms after ArrowLeft, frame ${shown.frames}`);
        expect(held.arrived).toBe(true);
        expect(shown.frames).toBe(1);

        held.respond('continue');
        await swipeDone(page);
        await expect(page.locator('#chat .last_mes .mes_text')).toHaveText('first reply');
        expect(await page.evaluate(() => stTest.context().chat.at(-1).node_id)).toBe(first);
    });

    test('rejected /api/chats/message/select reverts the swipe, toasts and keeps the draft', async ({ page }) => {
        test.setTimeout(90000);
        const { avatar, second } = await twoSwipes(page, mock.url);
        const held = await holdResponses(page, '**/api/chats/message/select');
        await chatBox(page).click();
        await page.keyboard.press('ArrowLeft');
        await expect.poll(() => held.arrived).toBe(true);
        await page.keyboard.type('typed meanwhile');
        held.respond('reject');
        await swipeDone(page);

        await expect(page.locator('#toast-container')).toContainText('Not saved');
        await expect(page.locator('#chat .last_mes .mes_text')).toHaveText('second reply');
        expect(await page.evaluate(() => { const m = stTest.context().chat.at(-1); return { swipe: stTest.context().siblingsOf(m).index, node: m.node_id, mes: m.mes }; })).toEqual({ swipe: 1, node: second, mes: 'second reply' });
        expect(await boxText(page)).toBe('typed meanwhile');
        expect(await page.evaluate(async () => (await import('/scripts/chat-box.js')).leavingChatBox()?.[0]?.owner)).toEqual({ message: second });

        await page.unrouteAll({ behavior: 'ignoreErrors' });
        await page.reload();
        await openCharacter(page, avatar);
        await expect(page.locator('#chat .last_mes .mes_text')).toHaveText('second reply');
    });

    test('switchToNode keeps the draft typed while it is pending', async ({ page }) => {
        test.setTimeout(90000);
        await twoSwipes(page, mock.url);
        await page.locator('#chat .last_mes .swipe_left').click();
        await swipeDone(page);
        await expect(page.locator('#chat .last_mes .mes_text')).toHaveText('first reply');
        const branch = await page.evaluate(async () => {
            // @ts-ignore
            const context = stTest.context();
            await context.sendMessageAsUser('on the first branch');
            return context.chat.at(-1).node_id;
        });
        await page.locator('#chat .mes[mesid="2"] .swipe_right').click();
        await swipeDone(page);
        await expect(page.locator('#chat .last_mes .mes_text')).toHaveText('second reply');

        const held = await holdResponses(page, '**/api/chats/message/select');
        await page.evaluate(branch => { void import('/script.js').then(script => script.switchToNode(branch)); }, branch);
        await expect.poll(() => held.arrived).toBe(true);
        await chatBox(page).click();
        await page.keyboard.type('typed on the way');
        held.respond('continue');

        await expect(page.locator('#chat .last_mes .mes_text')).toHaveText('on the first branch');
        expect(await boxText(page)).toBe('typed on the way');
        expect(await page.evaluate(async () => (await import('/scripts/chat-box.js')).leavingChatBox()?.[0]?.owner)).toEqual({ message: branch });
    });

    test('deleteMessage hides the message at once, then shows the /api/chats/message/cut result', async ({ page }) => {
        test.setTimeout(90000);
        const { avatar } = await twoSwipes(page, mock.url);
        const texts = () => page.locator('#chat .mes .mes_text');
        await expect(texts()).toHaveText(['Hello.', 'hello', 'second reply']);
        const held = await holdResponses(page, '**/api/chats/message/cut');
        await page.evaluate(() => { void import('/script.js').then(script => script.deleteMessage(1)); });
        await expect.poll(() => held.arrived).toBe(true);
        await expect(texts()).toHaveText(['Hello.', 'second reply']);

        const cut = page.waitForResponse(r => r.url().endsWith('/api/chats/message/cut') && !r.request().postDataJSON().preview);
        held.respond('continue');
        const shown = (await (await cut).json()).shown;
        expect(shown.messages.map((/** @type {any} */ m) => m.mes)).toEqual(['second reply']);
        await expect.poll(() => page.evaluate(() => stTest.context().chat.map(m => m.node_id))).toEqual([await page.evaluate(() => stTest.context().chat[0].node_id), shown.messages[0].node_id]);
        await expect(texts()).toHaveText(['Hello.', 'second reply']);
        await page.reload();
        await openCharacter(page, avatar);
        await expect(texts()).toHaveText(['Hello.', 'second reply']);
    });

    test('deleteMessage restores the message when /api/chats/message/cut fails', async ({ page }) => {
        test.setTimeout(90000);
        await twoSwipes(page, mock.url);
        const texts = () => page.locator('#chat .mes .mes_text');
        const held = await holdResponses(page, '**/api/chats/message/cut');
        await page.evaluate(() => { void import('/script.js').then(script => script.deleteMessage(1)); });
        await expect.poll(() => held.arrived).toBe(true);
        await expect(texts()).toHaveText(['Hello.', 'second reply']);

        held.respond('reject');
        await expect(texts()).toHaveText(['Hello.', 'hello', 'second reply']);
        expect(await page.evaluate(() => stTest.context().chat.map(m => m.mes))).toEqual(['Hello.', 'hello', 'second reply']);
    });

    test('sendMessageAsUser at an index shows the message at once, then takes node_id from /api/chats/message/graft', async ({ page }) => {
        test.setTimeout(90000);
        await twoSwipes(page, mock.url);
        const texts = () => page.locator('#chat .mes .mes_text');
        const held = await holdResponses(page, '**/api/chats/message/graft');
        await page.evaluate(() => { void stTest.context().sendMessageAsUser('inserted', 2); });
        await expect.poll(() => held.arrived).toBe(true);
        await expect(texts()).toHaveText(['Hello.', 'hello', 'inserted', 'second reply']);

        held.respond('continue');
        await expect.poll(() => page.evaluate(() => typeof stTest.context().chat[2].node_id)).toBe('string');
        await expect(texts()).toHaveText(['Hello.', 'hello', 'inserted', 'second reply']);
        expect(await page.evaluate(() => stTest.context().chat.map(m => m.node_id).every(id => typeof id === 'string'))).toBe(true);
    });

    test('Generate(regenerate) restores the reply when /api/generation/generate fails', async ({ page }) => {
        test.setTimeout(90000);
        await twoSwipes(page, mock.url);
        const texts = () => page.locator('#chat .mes .mes_text');
        const held = await holdResponses(page, '**/api/generation/generate');
        await page.evaluate(() => { void import('/script.js').then(script => script.Generate('regenerate').catch(() => {})); });
        await expect.poll(() => held.arrived).toBe(true);
        await expect(texts()).toHaveText(['Hello.', 'hello']);

        held.respond('reject');
        await expect(texts()).toHaveText(['Hello.', 'hello', 'second reply']);
        expect(await page.evaluate(() => stTest.context().chat.map(m => m.mes))).toEqual(['Hello.', 'hello', 'second reply']);
    });
});
