import { test, expect } from './fixtures.js';
import { testSetup, chatBox } from './frontent-test-utils.js';
import { startLlamaCpp, createCharacter, openCharacter, connectLlamaCpp } from './llamacpp-mock.js';

/**
 * @param {import('@playwright/test').Page} page
 */
async function setStreaming(page, streaming = false) {
    await page.evaluate(async (streaming) => {
        // @ts-ignore
        const context = stTest.context();
        context.textCompletionSettings.streaming = streaming;
        await (await import('/script.js')).saveSettings();
    }, streaming);
}

/**
 * @param {import('@playwright/test').Page} page
 * @param {string} avatar
 * @param {string[]} texts
 */
async function appendMessages(page, avatar, texts) {
    await page.evaluate(async ({ avatar, texts }) => {
        // @ts-ignore
        const context = stTest.context();
        const { ensureFirstMessageRow } = await import('/scripts/chat-store.js');
        const firstMessage = await ensureFirstMessageRow(0);
        const response = await fetch('/api/chats/message/append', {
            method: 'POST',
            headers: context.getRequestHeaders(),
            body: JSON.stringify({ avatar_url: avatar, after_node_id: firstMessage, messages: texts.map((mes, i) => ({ name: i % 2 ? 'Bot' : 'User', is_user: i % 2 === 0, mes, send_date: new Date().toISOString(), extra: {} })) }),
        });
        if (!response.ok) throw new Error(`append failed: ${response.status}`);
    }, { avatar, texts });
}

/**
 * @param {import('@playwright/test').Page} page
 */
async function reopenChat(page) {
    await page.evaluate(async () => {
        const { reloadCurrentChat } = await import('/script.js');
        await reloadCurrentChat();
    });
}

/**
 * @param {import('@playwright/test').Page} page
 * @returns {string[]}
 */
function countRequests(page) {
    /** @type {string[]} */
    const seen = [];
    page.on('request', (request) => {
        const path = new URL(request.url()).pathname;
        if (path === '/api/tokenizers/count' || path === '/api/tokenizers/current/count') seen.push(request.postData() ?? '');
    });
    return seen;
}

/**
 * @param {import('@playwright/test').Page} page
 * @param {number} mesId
 */
function counter(page, mesId) {
    return page.locator(`#chat .mes[mesid="${mesId}"] .tokenCounterDisplay`);
}

/**
 * @param {import('@playwright/test').Page} page
 * @param {string} name
 */
async function setUp(page, name, { streaming = false, mockOptions = {} } = {}) {
    const mock = await startLlamaCpp(mockOptions);
    await testSetup.awaitST({ page });
    const avatar = await createCharacter(page, name, `Greeting of ${name}`);
    await openCharacter(page, avatar);
    await connectLlamaCpp(page, mock.url);
    await setStreaming(page, streaming);
    return { mock, avatar };
}

/**
 * @param {import('@playwright/test').Page} page
 */
function generating(page) {
    // @ts-ignore
    return page.evaluate(() => stTest.context().chat.some((_, mesId) => stTest.context().isReplyGenerating?.(mesId)) || document.querySelector('#mes_stop')?.checkVisibility());
}

test('pushed token counts: arrive after the chat response, newest first, without /api/tokenizers/count', async ({ page }) => {
    const { mock, avatar } = await setUp(page, 'Pushed');
    try {
        const texts = Array.from({ length: 8 }, (_, i) => `Message ${i} has some words in it`);
        mock.state.tokenizeDelayMs = 700;
        mock.log.length = 0;
        const requested = countRequests(page);
        await appendMessages(page, avatar, texts);

        await reopenChat(page);
        await expect(page.locator('#chat .mes')).toHaveCount(texts.length + 1);
        await expect(counter(page, texts.length)).toHaveText('…');
        const waitingHeight = (await counter(page, texts.length).boundingBox())?.height;
        await expect(counter(page, texts.length)).toHaveText(/^\d+t$/, { timeout: 15000 });
        for (let mesId = 1; mesId <= texts.length; mesId++) await expect(counter(page, mesId)).toHaveText(/^\d+t$/, { timeout: 15000 });
        expect((await counter(page, texts.length).boundingBox())?.height).toBe(waitingHeight);

        const tokenized = mock.log.filter(entry => entry.url.startsWith('/tokenize')).map(entry => String(entry.body.content ?? ''));
        const order = tokenized.map(content => texts.findIndex(text => content.includes(text))).filter(i => i >= 0);
        expect(order[0]).toBe(texts.length - 1);
        expect(requested).toEqual([]);
    } finally {
        await mock.close();
    }
});

test('takePushedMessageCounts: ignores a count for another tokenizer key or text hash', async ({ page }) => {
    const { mock, avatar } = await setUp(page, 'Stale');
    try {
        mock.state.tokenizeDelayMs = 3000;
        await appendMessages(page, avatar, ['Only message with words']);
        await reopenChat(page);
        await expect(counter(page, 1)).toHaveText('…');
        await page.evaluate(async () => {
            // @ts-ignore
            const message = stTest.context().chat[1];
            const { tokenCountTextHash } = await import('/scripts/token-count-text.js');
            const { takePushedMessageCounts } = await import('/scripts/chat-store.js');
            takePushedMessageCounts([
                { node_id: message.node_id, hash: tokenCountTextHash(message.extra, message.mes), key: 'another tokenizer', count: 999 },
                { node_id: message.node_id, hash: tokenCountTextHash(message.extra, `${message.mes} changed`), key: message.extra.token_count_waiting, count: 998 },
            ]);
        });
        await expect(counter(page, 1)).toHaveText('…');
        await expect(counter(page, 1)).toHaveText(/^\d+t$/, { timeout: 15000 });
        await expect(counter(page, 1)).not.toHaveText(/^99[89]t$/);
    } finally {
        await mock.close();
    }
});

test('.tokenCounterDisplay: shows … during an edit and nothing after a failed edit', async ({ page }) => {
    const { mock, avatar } = await setUp(page, 'Edit');
    try {
        await appendMessages(page, avatar, ['Edited message']);
        await reopenChat(page);
        await expect(counter(page, 1)).toHaveText(/^\d+t$/, { timeout: 15000 });
        const before = await counter(page, 1).textContent();

        /** @type {() => void} */
        let release = () => {};
        const held = new Promise(resolve => { release = () => resolve(undefined); });
        await page.route('**/api/chats/message/edit', async (route) => {
            await held;
            await route.continue();
        });
        await page.locator('#chat .mes[mesid="1"] .mes_edit').click();
        await page.locator('.mes_editor .cm-content').fill('Edited message, now with many more words than it had before');
        await page.locator('#chat .mes[mesid="1"] .mes_edit_done').click();
        await expect(counter(page, 1)).toHaveText('…');
        release();
        await expect(counter(page, 1)).toHaveText(/^\d+t$/, { timeout: 15000 });
        await expect(counter(page, 1)).not.toHaveText(String(before));
        await page.unroute('**/api/chats/message/edit');

        await page.route('**/api/chats/message/edit', route => route.abort());
        await page.locator('#chat .mes[mesid="1"] .mes_edit').click();
        await page.locator('.mes_editor .cm-content').fill('A failed edit');
        await page.locator('#chat .mes[mesid="1"] .mes_edit_done').click();
        await expect(page.locator('#chat .mes[mesid="1"] .mes_text')).toContainText('A failed edit');
        await expect(counter(page, 1)).toHaveText('', { timeout: 15000 });
    } finally {
        await mock.close();
    }
});

test('.tokenCounterDisplay: counts a message stored by a failed generation without /api/tokenizers/count', async ({ page }) => {
    const { mock } = await setUp(page, 'Failed');
    try {
        mock.state.failCompletion = true;
        const requested = countRequests(page);
        await chatBox(page).fill('Hello, this will fail');
        await page.locator('#send_but').click();
        await expect(page.locator('#chat .mes[mesid="1"] .mes_text')).toContainText('Hello');
        await expect.poll(() => page.evaluate(() => {
            // @ts-ignore
            return typeof stTest.context().chat[1]?.node_id === 'string';
        }), { timeout: 15000 }).toBe(true);
        await expect(counter(page, 1)).toHaveText(/^\d+t$/, { timeout: 15000 });
        expect(requested).toEqual([]);
    } finally {
        await mock.close();
    }
});

test('#tokenizer change: recounts rendered messages with the newly loaded model\'s tokenizer', async ({ page }) => {
    const { mock, avatar } = await setUp(page, 'Swap');
    try {
        await appendMessages(page, avatar, ['Swapped model counts these words']);
        await reopenChat(page);
        await expect(counter(page, 1)).toHaveText(/^\d+t$/, { timeout: 15000 });
        const first = Number((await counter(page, 1).textContent())?.replace('t', ''));

        mock.state.loaded = 'another-model';
        mock.state.tokensPerWord = 2;
        await page.waitForTimeout(5500);
        await page.evaluate(() => {
            // @ts-ignore
            $('#tokenizer').trigger('change');
        });
        await expect(counter(page, 1)).toHaveText(`${first * 2}t`, { timeout: 15000 });
    } finally {
        await mock.close();
    }
});

for (const inGroup of [false]) {
    test(`.tokenCounterDisplay: counts the sent message while its reply streams${inGroup ? ' (group)' : ''}`, async ({ page }) => {
        const long = Array.from({ length: 60 }, (_, i) => `word${i}`).join(' ');
        const { mock, avatar } = await setUp(page, 'Streaming', { streaming: true, mockOptions: { reply: () => `Reply ${long}`, delayMs: 500, pieceDelayMs: 150 } });
        try {
            if (inGroup) {
                await page.evaluate(async (members) => {
                    // @ts-ignore
                    const context = stTest.context();
                    const response = await fetch('/api/groups/create', { method: 'POST', headers: context.getRequestHeaders(), body: JSON.stringify({ name: 'Streaming group', members }) });
                    if (!response.ok) throw new Error(`group create failed: ${response.status}`);
                    const { openGroupById } = await import('/scripts/group-chats.js');
                    await openGroupById(String((await response.json()).id));
                }, [avatar]);
                await expect(page.locator('#chat .mes[mesid="0"]')).toHaveCount(1);
            }
            const requested = countRequests(page);
            await chatBox(page).fill('Hello, a message with a few words');
            await page.locator('#send_but').click();
            await expect(page.locator('#chat .mes[mesid="2"] .mes_text')).toContainText('word1', { timeout: 15000 });
            await expect(counter(page, 1)).toHaveText(/^\d+t$/, { timeout: 5000 });
            await expect(counter(page, 0)).toHaveText(/^\d+t$/);
            expect(await generating(page)).toBe(true);
            await expect(page.locator('#chat .mes[mesid="2"] .mes_text')).not.toContainText('word59');
            await expect(page.locator('#send_but')).toBeVisible({ timeout: 30000 });
            expect(requested).toEqual([]);
        } finally {
            await mock.close();
        }
    });
}
