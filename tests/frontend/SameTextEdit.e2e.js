import { test, expect } from './fixtures.js';
import { testSetup, openCharacterManagementDrawer } from './frontent-test-utils.js';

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
    await openCharacterManagementDrawer(page);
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
 * A chat of the opening, a question and the reply `replies[0]`, the question's other replies stored beside it, and
 * `under` stored under `replies[1]`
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
        const { openCharacterChat, getCurrentChatId } = await import('/script.js');
        await openCharacterChat(getCurrentChatId());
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
        return { mes: m.mes, node_id: m.node_id, swipe_id: m.swipe_id ?? 0, swipes: m.swipes ? [...m.swipes] : [] };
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
        const { power_user } = await import('/scripts/power-user.js');
        power_user.auto_save_msg_edits = on;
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
 * The openings the server has now, as a push of them carries them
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
 * Delivers `pushed` as the change stream delivers a push of the openings
 * @param {import('@playwright/test').Page} page
 * @param {any} pushed
 */
async function deliverPush(page, pushed) {
    await page.evaluate(async (pushed) => {
        const { takeFirstMessageSwipes, firstMessageOwnerOf } = await import('/scripts/chat-store.js');
        await takeFirstMessageSwipes(firstMessageOwnerOf(pushed), pushed);
    }, pushed);
}

/**
 * Adds a stored opening, as another tab would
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
        if (!response.ok) throw new Error(`opening failed: ${response.status}`);
    }, { avatar, text });
}

const stamp = () => `${Date.now()}-${Math.floor(Math.random() * 1e6)}`;

test.describe('edit matching another swipe', () => {
    test.setTimeout(120000);
    test.beforeEach(testSetup.awaitST);
    test.afterEach(async ({ page }) => {
        await saveWhileTyping(page, false);
    });

    test('switches a reply to the swipe with that text', async ({ page }) => {
        const s = stamp();
        const replies = [`Two days ${s}`, `Three days ${s}`];
        const avatar = await createCharacter(page, `SameReply-${s}`, [`Hello ${s}`]);
        await openCharacter(page, avatar);
        await chatWithReplies(page, avatar, replies, `Fine ${s}`);
        const first = (await message(page, 2)).node_id;

        await startEdit(page, 2, replies[1]);
        await done(page, 2);

        await expect.poll(() => visibleTexts(page), { timeout: 10000 }).toEqual([`Hello ${s}`, 'How far is it?', replies[1], `Fine ${s}`]);
        expect((await message(page, 2)).swipe_id).toBe(0);
        await expect.poll(() => notices(page), { timeout: 10000 }).toContain('same as swipe 1');
        await expectNoWarnings(page);
        expect((await message(page, 2)).swipes).toEqual([replies[1]]);
        expect(await storedSwipes(page, (await message(page, 2)).node_id)).toEqual([replies[1]]);
        expect(first).not.toBe((await message(page, 2)).node_id);

        await page.reload();
        await testSetup.awaitST({ page });
        await openCharacter(page, avatar);
        await expect.poll(() => visibleTexts(page), { timeout: 10000 }).toEqual([`Hello ${s}`, 'How far is it?', replies[1], `Fine ${s}`]);
    });

    test('switches a reply only on Done when saving while typing is on', async ({ page }) => {
        const s = stamp();
        const replies = [`Two days ${s}`, `Three days ${s}`];
        const avatar = await createCharacter(page, `SameTyping-${s}`, [`Hello ${s}`]);
        await openCharacter(page, avatar);
        await chatWithReplies(page, avatar, replies, `Fine ${s}`);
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
        await expect.poll(() => visibleTexts(page), { timeout: 10000 }).toEqual([`Hello ${s}`, 'How far is it?', replies[1], `Fine ${s}`]);
        await expect.poll(() => notices(page), { timeout: 10000 }).toContain('same as swipe 1');
        expect(await storedSwipes(page, (await message(page, 2)).node_id)).toEqual([replies[1]]);
        await expectNoWarnings(page);
    });

    test('switches a new swipe to the existing swipe with that text', async ({ page }) => {
        const s = stamp();
        const replies = [`Two days ${s}`, `Three days ${s}`];
        const avatar = await createCharacter(page, `SameNew-${s}`, [`Hello ${s}`]);
        await openCharacter(page, avatar);
        await chatWithReplies(page, avatar, replies, `Fine ${s}`);
        const question = (await message(page, 1)).node_id;
        const first = (await message(page, 2)).node_id;

        const questionMessage = page.locator('#chat .mes[mesid="1"]');
        await questionMessage.hover();
        await questionMessage.locator('.swipe_right').click({ force: true });
        await expect(questionMessage.locator('.mes_editor .cm-content')).toBeVisible({ timeout: 10000 });
        await questionMessage.locator('.mes_editor .cm-content').fill('How far is it?');
        await questionMessage.locator('.mes_edit_done').click({ force: true });
        await expect.poll(() => visibleTexts(page), { timeout: 10000 }).toEqual([`Hello ${s}`, 'How far is it?', replies[0]]);
        expect((await message(page, 1)).node_id).toBe(question);
        await expect.poll(() => notices(page), { timeout: 10000 }).toContain('same as swipe 1');
        expect(await storedSwipes(page, question)).toEqual(['How far is it?']);

        await page.locator('#chat .mes[mesid="2"] .mes_edit').click();
        await page.locator('.mes_editor .cm-content').fill(replies[1]);
        await page.locator('#chat .mes[mesid="2"] .mes_edit_duplicate').click({ force: true });
        await expect.poll(() => visibleTexts(page), { timeout: 10000 }).toEqual([`Hello ${s}`, 'How far is it?', replies[1], `Fine ${s}`]);
        await expect(page.locator('.mes_editor .cm-content')).toHaveCount(0);
        await expect.poll(() => notices(page), { timeout: 10000 }).toContain('same as swipe 2');
        expect(await storedSwipes(page, first)).toEqual(replies);
        await expectNoWarnings(page);
    });

});

test.describe('the openings an edit answers and a push carries', () => {
    test.setTimeout(120000);
    test.beforeEach(testSetup.awaitST);

    test('keep the newer when an older push arrives after the edit\'s answer', async ({ page }) => {
        const s = stamp();
        const greeting = `Hello ${s}`;
        const avatar = await createCharacter(page, `PushAfter-${s}`, [greeting]);
        await openCharacter(page, avatar);
        await startEdit(page, 0, `Edited ${s}`);
        await done(page, 0);
        await expect.poll(async () => (await message(page, 0)).swipes, { timeout: 10000 }).toEqual([greeting, `Edited ${s}`]);
        const older = await openingsNow(page, avatar);

        await startEdit(page, 0, greeting);
        await done(page, 0);
        await expect.poll(async () => (await message(page, 0)).swipes, { timeout: 10000 }).toEqual([greeting]);
        await deliverPush(page, older);
        expect(await message(page, 0)).toMatchObject({ mes: greeting, swipes: [greeting] });
        expect(await firstMessageSwipes(page, avatar)).toEqual([{ stored: false, mes: greeting }]);
    });

    test('keep a newer push when the edit\'s answer arrives after it', async ({ page }) => {
        const s = stamp();
        const greeting = `Hello ${s}`;
        const added = `Added ${s}`;
        const avatar = await createCharacter(page, `AnswerAfter-${s}`, [greeting]);
        await openCharacter(page, avatar);
        await startEdit(page, 0, `Edited ${s}`);
        await done(page, 0);
        await expect.poll(async () => (await message(page, 0)).swipes, { timeout: 10000 }).toEqual([greeting, `Edited ${s}`]);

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
        expect((await message(page, 0)).swipes).toEqual([greeting, added]);
        expect(await firstMessageSwipes(page, avatar)).toEqual([{ stored: false, mes: greeting }, { stored: true, mes: added }]);
        await page.unroute('**/api/chats/message/edit');
    });
});
