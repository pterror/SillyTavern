import http from 'node:http';
import { test, expect } from './fixtures.js';
import { testSetup, openCharacterManagementDrawer, chatBox } from './frontent-test-utils.js';

if (process.env.PLAYWRIGHT_CHROME_PATH) {
    test.use({ launchOptions: { executablePath: process.env.PLAYWRIGHT_CHROME_PATH } });
}

const MODEL = 'reasoning-stored-model';

/**
 * @param {() => string} reply
 */
function startLlamaCpp(reply) {
    const server = http.createServer((req, res) => {
        let body = '';
        req.on('data', chunk => { body += chunk; });
        req.on('end', () => {
            const json = (value) => {
                res.writeHead(200, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify(value));
            };
            const path = (req.url ?? '').split('?')[0];
            if (path === '/props') return json({ model_alias: MODEL, model_path: `/models/${MODEL}.gguf`, build_info: 'b-reasoning', default_generation_settings: { n_ctx: 8192 } });
            if (path === '/v1/models') return json({ object: 'list', data: [{ id: MODEL, object: 'model' }] });
            if (path === '/tokenize') {
                const content = String(JSON.parse(body || '{}').content ?? '');
                return json({ tokens: content.split(/(?=\s)/).filter(Boolean).map((_, i) => 100 + i) });
            }
            if (path === '/completion') {
                const count = Math.max(1, Number(JSON.parse(body || '{}').n) || 1);
                const texts = Array.from({ length: count }, (_, index) => (index === 0 ? reply() : `${reply()} (choice ${index + 1})`));
                if (JSON.parse(body || '{}').stream === false) {
                    const results = texts.map((content, index) => ({ index, content, stop: true, model: MODEL, tokens_predicted: 6, tokens_evaluated: 10 }));
                    return json(count === 1 ? results[0] : results);
                }
                res.writeHead(200, { 'Content-Type': 'text/event-stream' });
                (async () => {
                    const longest = Math.max(...texts.map(text => text.length));
                    for (let i = 0; i < longest; i += 5) {
                        for (const [index, text] of texts.entries()) {
                            if (i >= text.length) continue;
                            res.write(`data: ${JSON.stringify({ index, content: text.slice(i, i + 5), stop: false })}\n\n`);
                            if (i + 5 >= text.length) res.write(`data: ${JSON.stringify({ index, content: '', stop: true })}\n\n`);
                        }
                        await new Promise(resolve => setTimeout(resolve, 5));
                    }
                    res.end();
                })();
                return;
            }
            if (path === '/health' || path === '/slots') return json({});
            res.writeHead(404, { 'Content-Type': 'application/json' });
            res.end('{}');
        });
    });
    return new Promise((resolve) => {
        server.listen(0, '127.0.0.1', () => {
            const { port } = /** @type {import('node:net').AddressInfo} */ (server.address());
            resolve({ url: `http://127.0.0.1:${port}`, close: () => new Promise(done => server.close(() => done())) });
        });
    });
}

/**
 * @param {import('@playwright/test').Page} page
 * @param {string} name
 */
function createCharacter(page, name) {
    return page.evaluate(async (name) => {
        // @ts-ignore
        const headers = stTest.context().getRequestHeaders({ omitContentType: true });
        const form = new FormData();
        form.set('ch_name', name);
        form.set('first_mes', 'Hello.');
        const response = await fetch('/api/characters/create', { method: 'POST', headers, body: form });
        if (!response.ok) throw new Error(`create failed: ${response.status}`);
        return response.text();
    }, name);
}

/**
 * @param {import('@playwright/test').Page} page
 * @param {string} avatar
 */
async function openCharacter(page, avatar) {
    await openCharacterManagementDrawer(page);
    await page.evaluate(async (avatar) => {
        // @ts-ignore
        await stTest.context().getCharacters();
        const { selectCharacterByAvatar } = await import('/script.js');
        await selectCharacterByAvatar(avatar);
    }, avatar);
    await expect(page.locator('#avatar_url_pole')).toHaveValue(avatar, { timeout: 10000 });
}

/**
 * @param {import('@playwright/test').Page} page
 * @param {string} url
 */
async function connectLlamaCpp(page, url) {
    if (!(await page.locator('#main_api').isVisible())) {
        await page.locator('#API-status-top').click();
        await page.locator('#main_api').waitFor({ state: 'visible' });
    }
    await page.selectOption('#main_api', 'textgenerationwebui', { force: true });
    await page.locator('#textgen_type').selectOption('llamacpp');
    await page.locator('#llamacpp_api_url_text').fill(url);
    await page.locator('#llamacpp_api_url_text').blur();
    await page.locator('#api_button_textgenerationwebui').click();
    // @ts-ignore
    await expect.poll(() => page.evaluate(() => stTest.context().onlineStatus), { timeout: 15000 }).not.toBe('no_connection');
    await page.locator('#API-status-top').click();
}

/**
 * @param {import('@playwright/test').Page} page
 * @param {{prefix: string, suffix: string}} format
 */
async function setReasoningFormat(page, { prefix, suffix }) {
    await page.evaluate(({ prefix, suffix }) => {
        const autoParse = /** @type {HTMLInputElement} */ (document.getElementById('reasoning_auto_parse'));
        autoParse.checked = true;
        autoParse.dispatchEvent(new Event('change', { bubbles: true }));
        for (const [id, value] of [['reasoning_prefix', prefix], ['reasoning_suffix', suffix]]) {
            const field = /** @type {HTMLTextAreaElement} */ (document.getElementById(id));
            field.value = value;
            field.dispatchEvent(new Event('input', { bubbles: true }));
        }
    }, { prefix, suffix });
}

/**
 * @param {import('@playwright/test').Page} page
 */
function lastReply(page) {
    return page.evaluate(async () => {
        // @ts-ignore
        const context = stTest.context();
        const at = context.chat.length - 1;
        const message = context.chat[at];
        const block = document.querySelector(`#chat .mes[mesid="${at}"]`);
        let stored = null;
        if (typeof message?.node_id === 'string') {
            const response = await fetch('/api/chats/ancestry', { method: 'POST', headers: context.getRequestHeaders(), body: JSON.stringify({ node_id: message.node_id }) });
            const path = (await response.json()).messages;
            const last = path[path.length - 1];
            stored = { mes: last.mes, reasoning: last.extra?.reasoning, type: last.extra?.reasoning_type };
        }
        return {
            mes: message?.mes,
            reasoning: message?.extra?.reasoning,
            renderedText: block?.querySelector('.mes_text')?.textContent?.trim(),
            renderedReasoning: block?.querySelector('.mes_reasoning')?.textContent?.trim(),
            reasoningVisible: block?.classList.contains('reasoning') ?? false,
            stored,
        };
    });
}

const FORMATS = [
    { name: 'custom', prefix: '<|channel>thought', suffix: '<channel|>' },
    { name: 'think', prefix: '<think>', suffix: '</think>' },
];

for (const streaming of [true, false]) {
    for (const format of FORMATS) {
        test(`stores reply reasoning apart from the text and shows it after reopening (${format.name}, ${streaming ? 'streaming' : 'not streaming'})`, async ({ page }) => {
            const stamp = `${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
            const reasoning = `Weighing the road ${stamp}.`;
            const reply = `Two days on foot ${stamp}.`;
            const mock = await startLlamaCpp(() => `${format.prefix}\n${reasoning}\n${format.suffix}\n\n${reply}`);
            try {
                await testSetup.awaitST({ page });
                const avatar = await createCharacter(page, `Thinker-${stamp}`);
                await openCharacter(page, avatar);
                await expect(page.locator('#chat .mes[mesid="0"]')).toHaveCount(1);
                await connectLlamaCpp(page, mock.url);
                await setReasoningFormat(page, format);
                // @ts-ignore
                await page.evaluate(async (streaming) => { stTest.context().textCompletionSettings.streaming = streaming; await (await import('/script.js')).saveSettings('textgenerationwebui_settings'); }, streaming);
                await page.waitForTimeout(2500);

                /** @type {string[]} */
                const edits = [];
                page.on('request', request => {
                    if (/\/api\/chats\/message\/edit/.test(request.url())) edits.push(request.url());
                });
                await chatBox(page).fill(`How far is it ${stamp}?`);
                await page.locator('#send_but').click();
                await expect(page.locator('#chat .mes[mesid="2"]')).toHaveCount(1, { timeout: 30000 });
                await expect(page.locator('#send_but')).toBeVisible({ timeout: 30000 });
                await expect.poll(() => page.evaluate(() => {
                    // @ts-ignore
                    const chat = stTest.context().chat;
                    return typeof chat[chat.length - 1]?.node_id === 'string';
                }), { timeout: 10000 }).toBe(true);

                const want = {
                    mes: reply,
                    reasoning,
                    renderedText: reply,
                    renderedReasoning: reasoning,
                    reasoningVisible: true,
                    stored: { mes: reply, reasoning, type: 'parsed' },
                };
                await expect.poll(() => lastReply(page), { timeout: 10000 }).toEqual(want);
                expect(edits, 'receiving the reply saves no edit of it').toEqual([]);

                const other = await createCharacter(page, `Other-${stamp}`);
                await openCharacter(page, other);
                await openCharacter(page, avatar);
                await expect(page.locator('#chat .mes')).toHaveCount(3, { timeout: 10000 });
                await expect.poll(() => lastReply(page), { timeout: 10000 }).toEqual(want);
            } finally {
                await mock.close();
            }
        });
    }
}

for (const streaming of [true, false]) {
    test(`an impersonation is written to the chat box as the server split it (${streaming ? 'streaming' : 'not streaming'})`, async ({ page }) => {
        const stamp = `${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
        const mock = await startLlamaCpp(() => `<think>\nWhat would I say ${stamp}?\n</think>\n\nI wave back ${stamp}.`);
        try {
            await testSetup.awaitST({ page });
            const avatar = await createCharacter(page, `Waver-${stamp}`);
            await openCharacter(page, avatar);
            await expect(page.locator('#chat .mes[mesid="0"]')).toHaveCount(1);
            await connectLlamaCpp(page, mock.url);
            await setReasoningFormat(page, { prefix: '<think>', suffix: '</think>' });
            // @ts-ignore
            await page.evaluate(async (streaming) => { stTest.context().textCompletionSettings.streaming = streaming; await (await import('/script.js')).saveSettings('textgenerationwebui_settings'); }, streaming);
            await page.waitForTimeout(2500);

            // @ts-ignore
            await page.evaluate(() => stTest.context().executeSlashCommandsWithOptions('/impersonate'));
            await expect.poll(() => page.evaluate(async () => (await import('/scripts/chat-box.js')).chatBoxText()), { timeout: 30000 }).toBe(`I wave back ${stamp}.`);
            await expect(page.locator('#chat .mes')).toHaveCount(1);
        } finally {
            await mock.close();
        }
    });
}

for (const streaming of [true, false]) {
    test(`shows each generated choice as a stored swipe with its reasoning split off (${streaming ? 'streaming' : 'not streaming'})`, async ({ page }) => {
        const stamp = `${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
        const mock = await startLlamaCpp(() => `<think>\nWeighing ${stamp}.\n</think>\n\nTwo days ${stamp}.`);
        try {
            await testSetup.awaitST({ page });
            const avatar = await createCharacter(page, `Chooser-${stamp}`);
            await openCharacter(page, avatar);
            await expect(page.locator('#chat .mes[mesid="0"]')).toHaveCount(1);
            await connectLlamaCpp(page, mock.url);
            await setReasoningFormat(page, { prefix: '<think>', suffix: '</think>' });
            await page.evaluate(async (streaming) => {
                // @ts-ignore
                const settings = stTest.context().textCompletionSettings;
                settings.streaming = streaming;
                settings.n = 3;
                await (await import('/script.js')).saveSettings('textgenerationwebui_settings');
            }, streaming);
            await page.waitForTimeout(2500);

            await chatBox(page).fill(`How far is it ${stamp}?`);
            await page.locator('#send_but').click();
            await expect(page.locator('#chat .mes[mesid="2"]')).toHaveCount(1, { timeout: 30000 });
            await expect(page.locator('#send_but')).toBeVisible({ timeout: 30000 });
            const shown = () => page.evaluate(() => {
                // @ts-ignore
                const chat = stTest.context().chat;
                const m = chat[chat.length - 1];
                return {
                    mes: m.mes, swipe_id: m.swipe_id, swipes: m.swipes,
                    reasonings: (m.swipe_info ?? []).map(info => info?.extra?.reasoning),
                    stored: (m.swipe_info ?? []).every(info => typeof info?.node_id === 'string'),
                };
            });
            await expect.poll(shown, { timeout: 10000 }).toEqual({
                mes: `Two days ${stamp}.`, swipe_id: 0,
                swipes: [`Two days ${stamp}.`, `Two days ${stamp}. (choice 2)`, `Two days ${stamp}. (choice 3)`],
                reasonings: [`Weighing ${stamp}.`, `Weighing ${stamp}.`, `Weighing ${stamp}.`],
                stored: true,
            });
        } finally {
            await mock.close();
        }
    });
}
