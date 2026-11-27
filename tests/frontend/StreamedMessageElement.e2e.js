import { test, expect } from './fixtures.js';
import { testSetup, chatBox } from './frontent-test-utils.js';
import { startLlamaCpp, createCharacter, openCharacter, connectLlamaCpp } from './llamacpp-mock.js';

if (process.env.PLAYWRIGHT_CHROME_PATH) {
    test.use({ launchOptions: { executablePath: process.env.PLAYWRIGHT_CHROME_PATH } });
}

/**
 * @param {number} words
 * @returns {string}
 */
function replyOf(words) {
    return Array.from({ length: words }, (_, i) => `word${i}`).join(' ');
}

/**
 * Opens a new character's chat, connected to `mockUrl` with streaming on.
 * @param {import('@playwright/test').Page} page
 * @param {string} mockUrl
 * @param {string} prefix
 */
async function openStreamingChat(page, mockUrl, prefix) {
    const avatar = await createCharacter(page, `${prefix}-${Date.now()}-${Math.floor(Math.random() * 1e6)}`);
    await openCharacter(page, avatar);
    await connectLlamaCpp(page, mockUrl);
    await page.evaluate(async () => {
        // @ts-ignore
        stTest.context().textCompletionSettings.streaming = true;
        await (await import('/script.js')).saveSettings('textgenerationwebui_settings');
    });
}

/**
 * @param {import('@playwright/test').Page} page
 * @param {string} text
 */
async function send(page, text) {
    await chatBox(page).fill(text);
    await page.locator('#send_but').click();
}

/**
 * @param {import('@playwright/test').Page} page
 */
const replyText = page => page.locator('#chat .mes[mesid="2"] .mes_text');

test.describe('the streamed message\'s element', () => {
    test('keeps drawing into the element that shows the message after it is drawn again mid-stream', async ({ page }) => {
        const WORDS = 80;
        const mock = await startLlamaCpp({ reply: () => replyOf(WORDS), pieceDelayMs: 40 });
        try {
            await testSetup.awaitST({ page });
            await openStreamingChat(page, mock.url, 'Rerender');
            await send(page, 'Say eighty words.');
            await expect(replyText(page)).toContainText('word5', { timeout: 30000 });

            const before = await page.evaluate(async () => {
                const old = document.querySelector('#chat .mes[mesid="2"]');
                // @ts-ignore
                window.oldReplyElement = old;
                await (await import('/script.js')).redisplayChat();
                // @ts-ignore
                return { replaced: document.querySelector('#chat .mes[mesid="2"]') !== old, oldText: old.querySelector('.mes_text').textContent };
            });
            expect(before.replaced).toBe(true);
            expect(before.oldText).not.toContain(`word${WORDS - 1}`);

            await expect(page.locator('#send_but')).toBeVisible({ timeout: 30000 });
            await expect(replyText(page)).toHaveText(replyOf(WORDS));
            const after = await page.evaluate(() => ({
                // @ts-ignore
                oldText: window.oldReplyElement.querySelector('.mes_text').textContent,
                // @ts-ignore
                oldConnected: window.oldReplyElement.isConnected,
                replies: document.querySelectorAll('#chat .mes[mesid="2"]').length,
            }));
            expect(after).toEqual({ oldText: before.oldText, oldConnected: false, replies: 1 });
        } finally {
            await mock.close();
        }
    });

    test('ends the stream cleanly when its message is deleted mid-stream', async ({ page }) => {
        const WORDS = 200;
        const mock = await startLlamaCpp({ reply: n => (n === 1 ? replyOf(WORDS) : 'The next reply.'), pieceDelayMs: 40 });
        try {
            await testSetup.awaitST({ page });
            await openStreamingChat(page, mock.url, 'DeleteMidStream');
            /** @type {string[]} */
            const pageErrors = [];
            page.on('pageerror', error => pageErrors.push(String(error)));
            /** @type {string[]} */
            const stops = [];
            page.on('request', request => {
                if (new URL(request.url()).pathname.includes('/generate/stop/')) stops.push(request.url());
            });

            await send(page, 'Say two hundred words.');
            await expect(replyText(page)).toContainText('word5', { timeout: 30000 });
            await page.evaluate(async () => { await (await import('/script.js')).deleteMessage(2); });

            await expect(page.locator('#send_but')).toBeVisible({ timeout: 5000 });
            await expect(page.locator('#mes_stop')).toBeHidden();
            await expect(page.locator('#chat .mes')).toHaveCount(2);
            // @ts-ignore
            expect(await page.evaluate(() => stTest.context().chat.length)).toBe(2);
            expect(stops).toHaveLength(1);

            await send(page, 'Again.');
            await expect(page.locator('#chat .mes[mesid="3"] .mes_text')).toHaveText('The next reply.', { timeout: 30000 });
            await expect(page.locator('#send_but')).toBeVisible({ timeout: 30000 });
            await expect(page.locator('#chat .mes')).toHaveCount(4);
            await expect(page.locator('#chat .mes .mes_text').filter({ hasText: 'word0' })).toHaveCount(0);
            expect(pageErrors).toEqual([]);
        } finally {
            await mock.close();
        }
    });

    test('draws each piece without looking the message up in the chat', async ({ page }) => {
        const WORDS = 200;
        const mock = await startLlamaCpp({ reply: () => replyOf(WORDS), pieceDelayMs: 20 });
        try {
            await testSetup.awaitST({ page });
            await openStreamingChat(page, mock.url, 'QueryCount');
            await page.evaluate(() => {
                const counts = { lookups: 0, draws: 0, counting: false };
                // @ts-ignore
                window.lookupCounts = counts;
                const names = /mesid/;
                const count = (/** @type {unknown} */ selector) => {
                    if (counts.counting && typeof selector === 'string' && names.test(selector)) counts.lookups++;
                };
                // @ts-ignore
                const jq = window.jQuery;
                const find = jq.fn.find;
                jq.fn.find = function (/** @type {unknown} */ selector) { count(selector); return find.apply(this, arguments); };
                const children = jq.fn.children;
                jq.fn.children = function (/** @type {unknown} */ selector) { count(selector); return children.apply(this, arguments); };
                for (const target of [Document.prototype, Element.prototype]) {
                    for (const name of /** @type {const} */ (['querySelector', 'querySelectorAll'])) {
                        const original = target[name];
                        target[name] = function (/** @type {string} */ selector) { count(selector); return original.call(this, selector); };
                    }
                }
                new MutationObserver(() => { if (counts.counting) counts.draws++; })
                    .observe(document.getElementById('chat'), { subtree: true, childList: true, characterData: true });
            });

            await send(page, 'Say two hundred words.');
            await expect(replyText(page)).toContainText('word10', { timeout: 30000 });
            // @ts-ignore
            await page.evaluate(() => { window.lookupCounts.counting = true; });
            await expect(replyText(page)).toContainText('word150', { timeout: 30000 });
            // @ts-ignore
            const counts = await page.evaluate(() => { window.lookupCounts.counting = false; return { ...window.lookupCounts }; });
            await test.info().attach('lookups while streaming', { body: JSON.stringify(counts), contentType: 'application/json' });
            expect(counts.draws).toBeGreaterThan(20);
            expect(counts.lookups).toBe(0);
            await expect(page.locator('#send_but')).toBeVisible({ timeout: 30000 });
            await expect(replyText(page)).toHaveText(replyOf(WORDS));
        } finally {
            await mock.close();
        }
    });
});
