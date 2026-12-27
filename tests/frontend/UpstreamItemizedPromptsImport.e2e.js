import fs from 'node:fs';
import path from 'node:path';

import { test, expect } from './fixtures.js';
import { characterNamed, testSetup, storedLine } from './frontent-test-utils.js';
import { write as writeCard } from '../../src/character-card-parser.js';

if (process.env.PLAYWRIGHT_CHROME_PATH) {
    test.use({ launchOptions: { executablePath: process.env.PLAYWRIGHT_CHROME_PATH } });
}

const NAME = 'Itemizer';
const CHAT = `${NAME} - 2024-05-05@10h00m00s`;
const card = JSON.stringify({ name: NAME, first_mes: 'Hello there.', spec: 'chara_card_v2', spec_version: '2.0', data: { name: NAME, first_mes: 'Hello there.', extensions: {} } });

test.use({
    freshAccount: true,
    upstreamFiles: {
        [`characters/${NAME}.png`]: writeCard(fs.readFileSync(path.join(import.meta.dirname, '..', '..', 'public', 'img', 'ai4.png')), card),
        [`chats/${NAME}/${CHAT}.jsonl`]: [
            { chat_metadata: {} },
            { name: NAME, is_user: false, mes: 'Greeting.', extra: {} },
            { name: 'User', is_user: true, mes: 'Hi.', extra: {} },
            { name: NAME, is_user: false, mes: 'Reply.', extra: {} },
        ].map(l => JSON.stringify(l)).join('\n'),
    },
});

test.describe('the import of upstream itemized prompts', () => {
    test('attaches entries to their messages and warns about unplaced ones', async ({ page }) => {
        await testSetup.awaitFreshST({ page });
        const character = await characterNamed(page, NAME);
        await expect.poll(async () => (await storedLine(page, character)).length).toBe(3);

        const left = await page.evaluate(async ({ chatId }) => {
            // As upstream's localforage lays the store out.
            const database = await new Promise((resolve, reject) => {
                const request = indexedDB.open('SillyTavern_Prompts', 2);
                request.onupgradeneeded = () => request.result.createObjectStore('keyvaluepairs');
                request.onsuccess = () => resolve(request.result);
                request.onerror = () => reject(request.error);
            });
            const store = (mode) => database.transaction('keyvaluepairs', mode).objectStore('keyvaluepairs');
            const done = (request) => new Promise((resolve, reject) => {
                request.onsuccess = () => resolve(request.result);
                request.onerror = () => reject(request.error);
            });
            const importPrompts = (await import('/ui/entry.js')).newUi().importUpstreamPrompts;
            await done(store('readwrite').put([
                { mesId: 0, rawPrompt: 'prompt for the greeting' },
                { mesId: 2, rawPrompt: 'prompt for the reply' },
                { mesId: 7, rawPrompt: 'past the end' },
            ], chatId));
            // The page also imports at its start; that run may land between these writes.
            const first = importPrompts();
            await done(store('readwrite').put([{ mesId: 0, rawPrompt: 'orphan' }], 'No such chat'));
            await Promise.all([first, importPrompts()]);
            const left = { chat: await done(store('readonly').get(chatId)), orphan: await done(store('readonly').get('No such chat')) };
            database.close();
            return left;
        }, { chatId: CHAT });
        expect(left.chat).toEqual([{ mesId: 7, rawPrompt: 'past the end' }]);
        expect(left.orphan).toEqual([{ mesId: 0, rawPrompt: 'orphan' }]);

        const warning = page.locator('[data-kit="notices"] [data-kit="status"]', { hasText: 'itemized' });
        await expect(warning).toContainText('No such chat', { timeout: 10000 });
        await expect(warning).toContainText(`${CHAT}, message 7`);
        await expect(warning).toHaveCount(1);

        const line = (await storedLine(page, character)).map(({ message }) => message);
        const stored = await page.evaluate(async (line) => {
            const headers = window['stTest'].context().getRequestHeaders();
            const found = [];
            for (const [index, message] of line.entries()) {
                const response = await fetch('/api/ui/replies.promptOf', { method: 'POST', headers, body: JSON.stringify({ message }) });
                if (response.ok) found.push([index, (await response.json()).value.rawPrompt]);
            }
            return found;
        }, line);
        expect(stored).toEqual([[0, 'prompt for the greeting'], [2, 'prompt for the reply']]);
    });
});
