import { test, expect } from './fixtures.js';
import { testSetup, openCharactersPage } from './frontent-test-utils.js';

if (process.env.PLAYWRIGHT_CHROME_PATH) {
    test.use({ launchOptions: { executablePath: process.env.PLAYWRIGHT_CHROME_PATH } });
}

/**
 * @param {import('@playwright/test').Page} page
 * @param {string} name
 * @param {string[]} greetings
 * @returns {Promise<string>}
 */
async function createCharacter(page, name, greetings) {
    return page.evaluate(async ({ name, greetings }) => {
        // @ts-ignore
        const headers = stTest.context().getRequestHeaders({ omitContentType: true });
        const form = new FormData();
        form.set('ch_name', name);
        form.set('first_mes', greetings[0]);
        for (const text of greetings.slice(1)) form.append('alternate_greetings', text);
        const response = await fetch('/api/characters/create', { method: 'POST', headers, body: form });
        if (!response.ok) throw new Error(`create failed: ${response.status}`);
        return response.text();
    }, { name, greetings });
}

/**
 * @param {import('@playwright/test').Page} page
 * @param {string} avatar
 */
async function openCharacter(page, avatar) {
    await openCharactersPage(page);
    await page.evaluate(async (avatar) => {
        // @ts-ignore
        await stTest.context().getCharacters();
        const { selectCharacterByAvatar } = await import('/script.js');
        await selectCharacterByAvatar(avatar);
    }, avatar);
    await expect(page.locator('#avatar_url_pole')).toHaveValue(avatar, { timeout: 10000 });
    await expect.poll(() => page.evaluate(() => {
        // @ts-ignore
        return typeof stTest.context().chat[0]?.node_id;
    }), { timeout: 10000 }).toBe('string');
}

/**
 * Seeds greeting, user question and reply `replies[0]`, stores `replies.slice(1)` as swipes of that reply and the
 * user message `under` after `replies[1]`, then selects `replies[0]`.
 * @param {import('@playwright/test').Page} page
 * @param {string} avatar
 * @param {string[]} replies
 * @param {string} under
 */
async function chatWithReplies(page, avatar, replies, under) {
    await page.evaluate(async ({ avatar, replies, under }) => {
        // @ts-ignore
        const context = stTest.context();
        const post = async (/** @type {string} */ path, /** @type {object} */ body) => {
            const response = await fetch(path, { method: 'POST', headers: context.getRequestHeaders(), body: JSON.stringify({ avatar_url: avatar, ...body }) });
            if (!response.ok) throw new Error(`${path} failed: ${response.status}`);
            return response.json();
        };
        const said = (/** @type {string} */ mes, is_user = false) => ({ name: is_user ? 'User' : 'Bot', is_user, mes, send_date: new Date().toISOString(), extra: {} });
        const { ensureFirstMessageRow } = await import('/scripts/chat-store.js');
        const firstMessage = await ensureFirstMessageRow(0);
        const [question, first] = (await post('/api/chats/message/append', { after_node_id: firstMessage, messages: [said('How far is it?', true), said(replies[0])] })).node_ids;
        const others = (await post('/api/chats/message/swipe', { sibling_node_id: first, contents: replies.slice(1).map(text => said(text)) })).node_ids;
        await post('/api/chats/message/append', { after_node_id: others[0], messages: [said(under, true)] });
        await post('/api/chats/message/select', { node_id: first });
        const { reloadCurrentChat } = await import('/script.js');
        await reloadCurrentChat();
        return question;
    }, { avatar, replies, under });
    await expect(page.locator('#chat .mes')).toHaveCount(3, { timeout: 10000 });
}

/**
 * @param {import('@playwright/test').Page} page
 * @param {number} mesId
 */
function message(page, mesId) {
    return page.evaluate((mesId) => {
        // @ts-ignore
        const m = stTest.context().chat[mesId];
        // @ts-ignore
        const place = stTest.context().siblingsOf(m);
        return { mes: m.mes, node_id: m.node_id, swipe_id: place.index, count: place.count };
    }, mesId);
}

/**
 * @param {import('@playwright/test').Page} page
 */
function visibleTexts(page) {
    // @ts-ignore
    return page.evaluate(() => stTest.context().chat.map(m => m.mes));
}

/**
 * @param {import('@playwright/test').Page} page
 * @param {string} nodeId
 */
function storedSwipes(page, nodeId) {
    return page.evaluate(async (nodeId) => {
        // @ts-ignore
        const context = stTest.context();
        const response = await fetch('/api/chats/swipes', { method: 'POST', headers: context.getRequestHeaders(), body: JSON.stringify({ node_id: nodeId }) });
        return (await response.json()).swipes.map((/** @type {any} */ a) => a.mes);
    }, nodeId);
}

/**
 * @param {import('@playwright/test').Page} page
 * @param {string} avatar
 */
async function firstMessageSwipes(page, avatar) {
    return page.evaluate(async (avatar) => {
        // @ts-ignore
        const headers = stTest.context().getRequestHeaders();
        const response = await fetch('/api/chats/first-message/swipes', { method: 'POST', headers, body: JSON.stringify({ avatar_url: avatar, offset: 0, limit: 100 }) });
        const body = await response.json();
        return body.swipes.map((/** @type {any} */ a) => ({ stored: a.node_id != null, mes: a.mes }));
    }, avatar);
}

/**
 * @param {import('@playwright/test').Page} page
 * @param {boolean} on
 */
async function saveWhileTyping(page, on) {
    await page.evaluate(async (on) => {
        (await import('/scripts/view-state.js')).setViewState('auto_save_msg_edits', on);
    }, on);
}

/**
 * @param {import('@playwright/test').Page} page
 * @param {number} mesId
 * @param {string} text
 */
async function startEdit(page, mesId, text) {
    await page.locator(`#chat .mes[mesid="${mesId}"] .mes_edit`).click();
    await page.locator('.mes_editor .cm-content').fill(text);
}

/**
 * @param {import('@playwright/test').Page} page
 * @param {number} mesId
 */
async function done(page, mesId) {
    await page.locator(`#chat .mes[mesid="${mesId}"] .mes_edit_done`).click();
}

/** @param {import('@playwright/test').Page} page */
const notices = page => page.evaluate(() => document.querySelector('#toast-container')?.textContent ?? '');

/** @param {import('@playwright/test').Page} page */
async function expectNoWarnings(page) {
    await expect(page.locator('#toast-container .toast-warning, #toast-container .toast-error').filter({ hasText: /save|saved|alternative|connection/i })).toHaveCount(0);
}

/**
 * @param {import('@playwright/test').Page} page
 * @param {string} path
 */
const responseTo = (page, path) => page.waitForResponse(r => new URL(r.url()).pathname === path, { timeout: 10000 });

/**
 * /api/chats/first-message/state shaped as a `first-message-state` push.
 * @param {import('@playwright/test').Page} page
 * @param {string} avatar
 */
function openingsNow(page, avatar) {
    return page.evaluate(async (avatar) => {
        // @ts-ignore
        const headers = stTest.context().getRequestHeaders();
        const response = await fetch('/api/chats/first-message/state', { method: 'POST', headers, body: JSON.stringify({ avatar_url: avatar }) });
        if (!response.ok) throw new Error(`state failed: ${response.status}`);
        return { type: 'first-message-state', avatar, ...(await response.json()) };
    }, avatar);
}

/**
 * Applies `pushed` through takeFirstMessage, as the change stream does.
 * @param {import('@playwright/test').Page} page
 * @param {any} pushed
 */
async function deliverPush(page, pushed) {
    await page.evaluate(async (pushed) => {
        const { takeFirstMessage, firstMessageOwnerOf } = await import('/scripts/chat-store.js');
        await takeFirstMessage(firstMessageOwnerOf(pushed), pushed);
    }, pushed);
}

/**
 * Stores a first-message swipe through /api/chats/message/swipe, as another tab would.
 * @param {import('@playwright/test').Page} page
 * @param {string} avatar
 * @param {string} text
 */
async function addOpening(page, avatar, text) {
    await page.evaluate(async ({ avatar, text }) => {
        // @ts-ignore
        const headers = stTest.context().getRequestHeaders();
        const body = { avatar_url: avatar, first_message: true, contents: [{ name: 'Bot', is_user: false, mes: text, send_date: new Date().toISOString(), extra: {} }] };
        const response = await fetch('/api/chats/message/swipe', { method: 'POST', headers, body: JSON.stringify(body) });
        if (!response.ok) throw new Error(`first-message swipe failed: ${response.status}`);
    }, { avatar, text });
}

test.describe('edit matching another swipe', () => {
    test.setTimeout(120000);
    test.beforeEach(testSetup.awaitST);

    test('switches a reply to the swipe with that text', async ({ page }) => {
        const replies = ['Two days', 'Three days'];
        const avatar = await createCharacter(page, 'SameReply', ['Hello']);
        await openCharacter(page, avatar);
        await chatWithReplies(page, avatar, replies, 'Fine');
        const first = (await message(page, 2)).node_id;

        await startEdit(page, 2, replies[1]);
        await done(page, 2);

        await expect.poll(() => visibleTexts(page), { timeout: 10000 }).toEqual(['Hello', 'How far is it?', replies[1], 'Fine']);
        expect((await message(page, 2)).swipe_id).toBe(0);
        await expect.poll(() => notices(page), { timeout: 10000 }).toContain('same as swipe 1');
        await expectNoWarnings(page);
        expect((await message(page, 2)).count).toBe(1);
        expect(await storedSwipes(page, (await message(page, 2)).node_id)).toEqual([replies[1]]);
        expect(first).not.toBe((await message(page, 2)).node_id);

        await page.reload();
        await testSetup.awaitST({ page });
        await openCharacter(page, avatar);
        await expect.poll(() => visibleTexts(page), { timeout: 10000 }).toEqual(['Hello', 'How far is it?', replies[1], 'Fine']);
    });

    test('switches a reply only on .mes_edit_done with auto_save_msg_edits on', async ({ page }) => {
        const replies = ['Two days', 'Three days'];
        const avatar = await createCharacter(page, 'SameTyping', ['Hello']);
        await openCharacter(page, avatar);
        await chatWithReplies(page, avatar, replies, 'Fine');
        const first = (await message(page, 2)).node_id;
        await saveWhileTyping(page, true);

        const typed = responseTo(page, '/api/chats/message/edit');
        await startEdit(page, 2, replies[1]);
        expect((await typed).status()).toBe(409);
        await page.waitForTimeout(500);
        await expect(page.locator('.mes_editor .cm-content')).toHaveText(replies[1]);
        expect((await message(page, 2)).node_id).toBe(first);
        expect(await notices(page)).not.toContain('same as swipe');
        expect(await storedSwipes(page, first)).toEqual(replies);

        const spaced = `${replies[1]} `;
        const saved = responseTo(page, '/api/chats/message/edit');
        await page.locator('.mes_editor .cm-content').fill(spaced);
        expect((await saved).ok()).toBe(true);
        await done(page, 2);
        await expect.poll(() => storedSwipes(page, first), { timeout: 10000 }).toEqual([spaced, replies[1]]);
        expect((await message(page, 2)).node_id).toBe(first);
        expect(await notices(page)).not.toContain('same as swipe');
        await expectNoWarnings(page);

        const again = responseTo(page, '/api/chats/message/edit');
        await startEdit(page, 2, replies[1]);
        expect((await again).status()).toBe(409);
        await done(page, 2);
        await expect.poll(() => visibleTexts(page), { timeout: 10000 }).toEqual(['Hello', 'How far is it?', replies[1], 'Fine']);
        await expect.poll(() => notices(page), { timeout: 10000 }).toContain('same as swipe 1');
        expect(await storedSwipes(page, (await message(page, 2)).node_id)).toEqual([replies[1]]);
        await expectNoWarnings(page);
    });

    test('switches a new swipe to the existing swipe with that text', async ({ page }) => {
        const replies = ['Two days', 'Three days'];
        const avatar = await createCharacter(page, 'SameNew', ['Hello']);
        await openCharacter(page, avatar);
        await chatWithReplies(page, avatar, replies, 'Fine');
        const question = (await message(page, 1)).node_id;
        const first = (await message(page, 2)).node_id;

        const questionMessage = page.locator('#chat .mes[mesid="1"]');
        await questionMessage.hover();
        await questionMessage.locator('.swipe_right').click({ force: true });
        await expect(questionMessage.locator('.mes_editor .cm-content')).toBeVisible({ timeout: 10000 });
        await questionMessage.locator('.mes_editor .cm-content').fill('How far is it?');
        await questionMessage.locator('.mes_edit_done').click({ force: true });
        await expect.poll(() => visibleTexts(page), { timeout: 10000 }).toEqual(['Hello', 'How far is it?', replies[0]]);
        expect((await message(page, 1)).node_id).toBe(question);
        await expect.poll(() => notices(page), { timeout: 10000 }).toContain('same as swipe 1');
        expect(await storedSwipes(page, question)).toEqual(['How far is it?']);

        await page.locator('#chat .mes[mesid="2"] .mes_edit').click();
        await page.locator('.mes_editor .cm-content').fill(replies[1]);
        await page.locator('#chat .mes[mesid="2"] .mes_edit_duplicate').click({ force: true });
        await expect.poll(() => visibleTexts(page), { timeout: 10000 }).toEqual(['Hello', 'How far is it?', replies[1], 'Fine']);
        await expect(page.locator('.mes_editor .cm-content')).toHaveCount(0);
        await expect.poll(() => notices(page), { timeout: 10000 }).toContain('same as swipe 2');
        expect(await storedSwipes(page, first)).toEqual(replies);
        await expectNoWarnings(page);
    });

});

test.describe('first-message edit response vs first-message-state push', () => {
    test.setTimeout(120000);
    test.beforeEach(testSetup.awaitST);

    test('ignores an older push that arrives after the edit response', async ({ page }) => {
        const greeting = 'Hello';
        const avatar = await createCharacter(page, 'PushAfter', [greeting]);
        await openCharacter(page, avatar);
        await startEdit(page, 0, 'Edited');
        await done(page, 0);
        await expect.poll(async () => (await message(page, 0)).count, { timeout: 10000 }).toBe(2);
        const older = await openingsNow(page, avatar);

        await startEdit(page, 0, greeting);
        await done(page, 0);
        await expect.poll(async () => (await message(page, 0)).count, { timeout: 10000 }).toBe(1);
        await deliverPush(page, older);
        expect(await message(page, 0)).toMatchObject({ mes: greeting, count: 1 });
        expect(await firstMessageSwipes(page, avatar)).toEqual([{ stored: false, mes: greeting }]);
    });

    test('keeps a newer push when the edit response arrives after it', async ({ page }) => {
        const greeting = 'Hello';
        const added = 'Added';
        const avatar = await createCharacter(page, 'AnswerAfter', [greeting]);
        await openCharacter(page, avatar);
        await startEdit(page, 0, 'Edited');
        await done(page, 0);
        await expect.poll(async () => (await message(page, 0)).count, { timeout: 10000 }).toBe(2);

        /** @type {() => void} */
        let release = () => {};
        const released = new Promise(resolve => { release = () => resolve(undefined); });
        /** @type {() => void} */
        let answered = () => {};
        const answeredOnServer = new Promise(resolve => { answered = () => resolve(undefined); });
        await page.route('**/api/chats/message/edit', async route => {
            const response = await route.fetch();
            answered();
            await released;
            await route.fulfill({ response });
        });
        await startEdit(page, 0, greeting);
        await done(page, 0);
        await answeredOnServer;
        await addOpening(page, avatar, added);
        await deliverPush(page, await openingsNow(page, avatar));

        release();
        await expect.poll(() => notices(page), { timeout: 10000 }).toContain('same as swipe');
        expect((await message(page, 0)).count).toBe(2);
        expect(await firstMessageSwipes(page, avatar)).toEqual([{ stored: false, mes: greeting }, { stored: true, mes: added }]);
    });
});
