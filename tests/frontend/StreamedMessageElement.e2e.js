import { test, expect } from './fixtures.js';
import { testSetup, chatBox, awaitLoaderGone } from './frontent-test-utils.js';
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
 * @returns {Promise<string>} the character's avatar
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
    return avatar;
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

    for (const how of /** @type {const} */ (['deleted', 'stopped and deleted at once'])) {
        test(`stores nothing of a reply ${how} mid-stream, across a reload and the next send`, async ({ page }) => {
            const WORDS = 200;
            const mock = await startLlamaCpp({ reply: n => (n === 1 ? replyOf(WORDS) : 'The next reply.'), pieceDelayMs: 40 });
            try {
                await testSetup.awaitST({ page });
                const avatar = await openStreamingChat(page, mock.url, 'DeleteMidStream');
                /** @type {string[]} */
                const pageErrors = [];
                page.on('pageerror', error => pageErrors.push(String(error)));

                await send(page, 'Say two hundred words.');
                await expect(replyText(page)).toContainText('word5', { timeout: 30000 });
                const discarded = page.waitForResponse(response => new URL(response.url()).pathname.includes('/api/generation/generate/discard/'));
                await page.evaluate(async (stopFirst) => {
                    const { deleteMessage } = await import('/script.js');
                    if (stopFirst) document.querySelector('#mes_stop')?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
                    await deleteMessage(2);
                }, how !== 'deleted');
                expect(await (await discarded).json()).toEqual({ state: 'discarded' });

                await expect(page.locator('#send_but')).toBeVisible({ timeout: 5000 });
                await expect(page.locator('#mes_stop')).toBeHidden();
                await expect(page.locator('#chat .mes')).toHaveCount(2);
                expect(pageErrors).toEqual([]);

                await page.reload();
                await page.waitForFunction('document.getElementById("preloader") === null', { timeout: 0 });
                await awaitLoaderGone(page);
                await page.waitForFunction(() => window['stTest']?.ready(), null, { timeout: 0 });
                await openCharacter(page, avatar);
                await connectLlamaCpp(page, mock.url);
                await expect(page.locator('#chat .mes')).toHaveCount(2, { timeout: 15000 });
                await expect(page.locator('#chat .mes[mesid="1"] .mes_text')).toHaveText('Say two hundred words.');

                await send(page, 'Again.');
                await expect(page.locator('#chat .mes[mesid="3"] .mes_text')).toHaveText('The next reply.', { timeout: 30000 });
                await expect(page.locator('#send_but')).toBeVisible({ timeout: 30000 });
                await expect.poll(() => page.evaluate(() => {
                    // @ts-ignore
                    const chat = stTest.context().chat;
                    return chat.length === 4 && chat.every(m => typeof m.node_id === 'string');
                }), { timeout: 10000 }).toBe(true);
                const stored = await page.evaluate(async () => {
                    // @ts-ignore
                    const context = stTest.context();
                    const post = async (url, body) => (await fetch(url, { method: 'POST', headers: context.getRequestHeaders(), body: JSON.stringify(body) })).json();
                    const alternatives = async (/** @type {string} */ nodeId) => (await post('/api/chats/swipes', { node_id: nodeId })).swipes.map(s => String(s.mes));
                    const [, sent, again, reply] = context.chat;
                    return {
                        path: (await post('/api/chats/ancestry', { node_id: reply.node_id })).messages.map(m => String(m.mes)),
                        underSent: await alternatives(again.node_id),
                        sentAlternatives: await alternatives(sent.node_id),
                        replyAlternatives: await alternatives(reply.node_id),
                    };
                });
                await test.info().attach('stored', { body: JSON.stringify(stored, null, 2), contentType: 'application/json' });
                expect(stored.path.slice(1)).toEqual(['Say two hundred words.', 'Again.', 'The next reply.']);
                expect(stored.underSent).toEqual(['Again.']);
                expect(stored.sentAlternatives).toEqual(['Say two hundred words.']);
                expect(stored.replyAlternatives).toEqual(['The next reply.']);
                await expect(page.locator('#chat .mes .mes_text').filter({ hasText: 'word0' })).toHaveCount(0);
                expect(pageErrors).toEqual([]);
            } finally {
                await mock.close();
            }
        });
    }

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

test.describe('stream diagnostics', () => {
    test('report how much stack a draw that ran out of it began with, with its text and the error', async ({ page, context }) => {
        const WORDS = 60;
        const mock = await startLlamaCpp({ reply: () => replyOf(WORDS), pieceDelayMs: 40 });
        try {
            await context.grantPermissions(['clipboard-read', 'clipboard-write']);
            await testSetup.awaitST({ page });
            await page.goto('/?streamDiagnostics');
            await page.waitForFunction('document.getElementById("preloader") === null', { timeout: 0 });
            await awaitLoaderGone(page);
            await page.waitForFunction(() => window['stTest']?.ready(), null, { timeout: 0 });
            await openStreamingChat(page, mock.url, 'Diagnostics');

            const probe = await page.evaluate(async () => {
                const { stackFramesFree, PROBE_FRAMES } = await import('/scripts/stream-diagnostics.js');
                /** @type {(depth: number) => number} */
                const deep = depth => (depth > 0 ? deep(depth - 1) + 0 : stackFramesFree(Number.MAX_SAFE_INTEGER));
                const top = stackFramesFree(Number.MAX_SAFE_INTEGER);
                return { atTop: stackFramesFree(), limit: PROBE_FRAMES, top, deep: deep(Math.floor(top / 2)) };
            });
            expect(probe.atTop).toBe(probe.limit);
            expect(probe.deep).toBeLessThan(probe.top * 0.75);

            await page.evaluate(async () => {
                const { StreamingProcessor } = await import('/script.js');
                const draw = StreamingProcessor.prototype.onProgressStreaming;
                StreamingProcessor.prototype.onProgressStreaming = function (messageId, text, isFinal) {
                    if (String(text).includes('word20')) {
                        const recurse = () => recurse();
                        recurse();
                    }
                    return draw.call(this, messageId, text, isFinal);
                };
            });

            await send(page, 'Say sixty words.');
            const toast = page.locator('.toast-error').filter({ hasText: 'SillyTavern stream draw ran out of stack' });
            await expect(toast).toBeVisible({ timeout: 30000 });
            await expect(toast.locator('.toast-title')).toHaveText('Stream ran out of stack (report copied)');
            const report = JSON.parse(await toast.locator('.toast-message').innerText());
            await test.info().attach('report', { body: JSON.stringify(report, null, 2), contentType: 'application/json' });
            expect(report.draw.messageId).toBe(2);
            expect(report.draw.stackFramesFree).toBe(report.draw.probeFrames);
            expect(report.draw.textLength).toBeGreaterThan('word0 word20'.length);
            expect(report.draw.textOpening).toMatch(/^word0 word1 /);
            expect(report.error.name).toBe('RangeError');
            expect(report.error.message).toMatch(/call stack/i);
            expect(report.error.stack).toContain('recurse');
            const copied = JSON.parse(await page.evaluate(() => navigator.clipboard.readText()));
            expect(copied).toEqual(report);
            await expect(page.locator('#send_but')).toBeVisible({ timeout: 10000 });
        } finally {
            await mock.close();
        }
    });
});
