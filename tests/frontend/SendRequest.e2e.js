import { test, expect } from './fixtures.js';
import { testSetup, chatBox } from './frontent-test-utils.js';
import { startLlamaCpp, createCharacter, openCharacter, connectLlamaCpp } from './llamacpp-mock.js';

test.describe('sending a message', () => {
    test.beforeEach(testSetup.awaitST);

    test('makes one request and stores the chat as shown', async ({ page }) => {
        const mock = await startLlamaCpp({ reply: n => `Mock reply ${n}.` });
        try {
            const avatar = await createCharacter(page, 'Send', 'Greeting');
            await openCharacter(page, avatar);
            await connectLlamaCpp(page, mock.url);

            /** @type {string[]} */
            const requests = [];
            const record = (/** @type {import('@playwright/test').Request} */ request) => {
                const url = new URL(request.url());
                // The siblings a shown message has are read for the moves to them, apart from what a send asks; the tab
                // reports the user's input (`/api/tab/used`); images and fonts load as they are shown.
                const others = ['/api/ui/events', '/api/chats/near-siblings', '/api/tab/used'];
                if (url.pathname.startsWith('/api/') && !others.includes(url.pathname)) requests.push(`${request.method()} ${url.pathname}`);
            };
            page.on('request', record);
            await chatBox(page).fill('Hello');
            await page.locator('#send_but').click();
            await expect(page.locator('#chat .mes[mesid="1"] .mes_text')).toContainText('Hello', { timeout: 1000 });
            await expect(page.locator('#chat .mes[mesid="2"] .mes_text')).toContainText('Mock reply 1', { timeout: 30000 });
            await page.waitForTimeout(2500);

            await page.locator('#chat .mes[mesid="2"] .swipe_right').click();
            await expect(page.locator('#chat .mes[mesid="2"] .mes_text')).toContainText('Mock reply 2', { timeout: 30000 });
            await page.waitForTimeout(2500);
            page.off('request', record);
            expect(requests).toEqual(['POST /api/generation/generate', 'POST /api/generation/generate']);

            await page.reload();
            await testSetup.awaitST({ page });
            await openCharacter(page, avatar);
            await expect(page.locator('#chat .mes[mesid="2"] .mes_text')).toContainText('Mock reply 2', { timeout: 15000 });
            const stored = await page.evaluate(() => {
                // @ts-ignore
                const context = stTest.context();
                return { userExtra: context.chat[1].extra ?? {}, tainted: context.chatMetadata.tainted === true };
            });
            expect('reasoning' in stored.userExtra).toBe(false);
            expect(stored.tainted).toBe(true);
        } finally {
            await mock.close();
        }
    });

    for (const streaming of [true, false]) {
        test(`shows only the stored text in a new swipe (${streaming ? 'streaming' : 'not streaming'})`, async ({ page }) => {
            const mock = await startLlamaCpp({ reply: n => `Mock reply ${n}.`, delayMs: 1500 });
            try {
                const avatar = await createCharacter(page, 'Stale', 'Greeting');
                await openCharacter(page, avatar);
                await connectLlamaCpp(page, mock.url);
                // @ts-ignore
                await page.evaluate(async (streaming) => { stTest.context().textCompletionSettings.streaming = streaming; await (await import('/script.js')).saveSettings('textgenerationwebui_settings'); }, streaming);
                await chatBox(page).fill('Hello');
                await page.locator('#send_but').click();
                await expect(page.locator('#chat .mes[mesid="2"] .mes_text')).toContainText('Mock reply 1', { timeout: 30000 });

                await page.evaluate(async () => {
                    // @ts-ignore
                    const context = stTest.context();
                    const { chatOpPatch } = await import('/scripts/chat-store.js');
                    await chatOpPatch([{ node_id: context.chat[2].node_id, patch: {
                        'extra.media': [{ url: 'img/ai4.png', type: 'image', source: 'api' }],
                        'extra.inline_image': true,
                        'extra.reasoning': 'Old thought',
                        'extra.reasoning_type': 'parsed',
                    } }]);
                    const { reloadCurrentChat } = await import('/script.js');
                    await reloadCurrentChat();
                });
                await expect(page.locator('#chat .mes[mesid="2"] .mes_media_wrapper img')).toHaveCount(1, { timeout: 10000 });
                await expect(page.locator('#chat .mes[mesid="2"] .mes_reasoning')).toContainText('Old thought');

                await page.evaluate(() => {
                    // @ts-ignore
                    window.__stale = [];
                    // @ts-ignore
                    const newIndex = stTest.context().siblingsOf(stTest.context().chat[2]).count;
                    const sample = () => {
                        const mes = document.querySelector('#chat .mes[mesid="2"]');
                        // @ts-ignore
                        const message = stTest.context().chat[2];
                        const extra = message?.extra ?? {};
                        const seen = [];
                        const renderedOld = (mes?.querySelector('.mes_text')?.textContent ?? '').includes('Mock reply 1');
                        // @ts-ignore
                        if (stTest.context().siblingsOf(message).index !== newIndex || renderedOld) { if (!window.__staleDone) requestAnimationFrame(sample); return; }
                        // @ts-ignore
                        window.__sampled = (window.__sampled ?? 0) + 1;
                        if (mes?.querySelector('.mes_media_wrapper img')) seen.push('media shown');
                        if (mes?.querySelector('.mes_reasoning')?.textContent?.includes('Old thought')) seen.push('reasoning shown');
                        if (Array.isArray(extra.media) && extra.media.length) seen.push('media held');
                        if (String(extra.reasoning ?? '').includes('Old thought')) seen.push('reasoning held');
                        // @ts-ignore
                        if (seen.length) window.__stale.push(seen.join(', '));
                        // @ts-ignore
                        if (!window.__staleDone) requestAnimationFrame(sample);
                    };
                    // @ts-ignore
                    window.__staleDone = false;
                    requestAnimationFrame(sample);
                });
                await page.locator('#chat .mes[mesid="2"] .swipe_right').click();
                await expect(page.locator('#chat .mes[mesid="2"] .mes_text')).toContainText('Mock reply 2', { timeout: 30000 });
                await page.waitForTimeout(1000);
                // @ts-ignore
                const stale = await page.evaluate(() => { window.__staleDone = true; return { seen: [...new Set(window.__stale)], sampled: window.__sampled ?? 0 }; });
                expect(stale.seen).toEqual([]);
                expect(stale.sampled).toBeGreaterThan(30);

                const pageAndStored = await page.evaluate(async (avatar) => {
                    // @ts-ignore
                    const context = stTest.context();
                    const response = await fetch('/api/chats/open', { method: 'POST', headers: context.getRequestHeaders(), body: JSON.stringify({ avatar_url: avatar }) });
                    const stored = (await response.json()).messages[2];
                    const countFields = ['token_count', 'token_count_hash', 'token_count_key', 'token_count_waiting', 'text_token_count'];
                    const withoutCounts = (/** @type {Record<string, any>} */ extra) => Object.fromEntries(Object.entries(extra).filter(([key]) => !countFields.includes(key)));
                    return { page: JSON.parse(JSON.stringify(withoutCounts(context.chat[2].extra))), stored: withoutCounts(stored.extra), counted: typeof context.chat[2].extra.token_count === 'number' };
                }, avatar);
                expect(pageAndStored.page).toEqual(pageAndStored.stored);
                expect(pageAndStored.counted).toBe(true);
            } finally {
                await mock.close();
            }
        });
    }

});
