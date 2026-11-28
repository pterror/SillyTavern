import { test, expect } from './fixtures.js';
import { listEdit, openGreetingsList } from './swipes-list.js';
import { testSetup, openCharacterManagementDrawer } from './frontent-test-utils.js';

if (process.env.PLAYWRIGHT_CHROME_PATH) {
    test.use({ launchOptions: { executablePath: process.env.PLAYWRIGHT_CHROME_PATH } });
}

/**
 * @param {import('@playwright/test').Page} page
 */
async function awaitAppReady(page) {
    await page.evaluate(() => new Promise((resolve) => {
        // @ts-ignore
        const ctx = stTest.context();
        ctx.eventSource.once(ctx.eventTypes.APP_READY, resolve);
    }));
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
 * @param {string} name
 * @param {string[]} texts
 * @returns {Promise<string[]>}
 */
async function storeFirstMessages(page, avatar, name, texts, origins = []) {
    return page.evaluate(async ({ avatar, name, texts, origins }) => {
        // @ts-ignore
        const headers = stTest.context().getRequestHeaders();
        const contents = texts.map((mes, i) => ({ name, is_user: false, is_system: false, send_date: Date.now(), mes, extra: Number.isInteger(origins[i]) ? { greeting_id: origins[i] } : {} }));
        const post = async (url, body) => {
            const response = await fetch(url, { method: 'POST', headers, body: JSON.stringify(body) });
            if (!response.ok) throw new Error(`${url} failed: ${response.status}`);
            return response.json();
        };
        const selected = await post('/api/chats/message/select', { avatar_url: avatar, first_message: { refs: ['opening'], messages: [contents[0]] } });
        const first = selected.stored.find((/** @type {any} */ s) => s.ref === 'opening').node_id;
        if (contents.length === 1) return [first];
        const added = await post('/api/chats/message/swipe', { avatar_url: avatar, sibling_node_id: first, contents: contents.slice(1) });
        return [first, ...added.node_ids];
    }, { avatar, name, texts, origins });
}

/**
 * @param {import('@playwright/test').Page} page
 * @param {string} avatar
 * @returns {Promise<{total: number, stored: number, swipes: {node_id: string|null, mes: string}[]}>}
 */
async function fetchFirstMessageSwipes(page, avatar) {
    return page.evaluate(async (avatar) => {
        // @ts-ignore
        const headers = stTest.context().getRequestHeaders();
        const response = await fetch('/api/chats/first-message/swipes', { method: 'POST', headers, body: JSON.stringify({ avatar_url: avatar, offset: 0, limit: 1000 }) });
        const body = await response.json();
        return {
            total: body.total,
            stored: body.stored,
            swipes: body.swipes.map(a => ({ node_id: a.node_id, mes: a.mes })),
        };
    }, avatar);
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
    await expect(page.locator('#chat .mes[mesid="0"]')).toHaveCount(1);
}

/**
 * @param {import('@playwright/test').Page} page
 */
async function firstMessageState(page) {
    return page.evaluate(() => {
        // @ts-ignore
        const chat = stTest.context().chat;
        const m = chat[0];
        // @ts-ignore
        const place = stTest.context().siblingsOf(m);
        return { length: chat.length, mes: m?.mes, node_id: m?.node_id, index: place.index, count: place.count };
    });
}

/**
 * @param {import('@playwright/test').Page} page
 * @param {number} swipeId
 * @param {string} text
 */
async function showSwipe(page, swipeId, text) {
    await page.evaluate(async (swipeId) => {
        const { swipe } = await import('/script.js');
        const { SWIPE_DIRECTION, SWIPE_SOURCE } = await import('/scripts/constants.js');
        // @ts-ignore
        const current = stTest.context().siblingsOf(stTest.context().chat[0]).index;
        const direction = swipeId > current ? SWIPE_DIRECTION.RIGHT : SWIPE_DIRECTION.LEFT;
        await swipe(null, direction, { source: SWIPE_SOURCE.SWIPE_PICKER, forceMesId: 0, forceSibling: await (await import('/scripts/node-navigation.js')).siblingNameAt(0, swipeId) });
    }, swipeId);
    await expect.poll(async () => (await firstMessageState(page)).mes, { timeout: 10000 }).toBe(text);
    await expect(page.locator('#chat .mes[mesid="0"] .mes_text')).toHaveText(text);
}

/**
 * The chat writes the page asks for
 * @param {import('@playwright/test').Page} page
 * @returns {string[]}
 */
function recordChatWrites(page) {
    const writes = [];
    const reads = ['/api/chats/first-message/swipes', '/api/chats/first-message/state', '/api/chats/near-siblings'];
    page.on('request', (request) => {
        if (request.method() !== 'POST') return;
        const path = new URL(request.url()).pathname;
        if (path.startsWith('/api/chats/') && !reads.includes(path)) writes.push(path);
    });
    return writes;
}

const openGreetingsPopup = openGreetingsList;
const popupEdit = listEdit;
/**
 * @param {import('@playwright/test').Page} page
 * @param {string} name
 * @returns {Promise<string>}
 */
async function createPersona(page, name) {
    return page.evaluate(async (name) => {
        // @ts-ignore
        const commands = stTest.context().SlashCommandParser.commands;
        return String(await commands['persona-create'].callback({ name, select: 'false' }));
    }, name);
}

/**
 * @param {import('@playwright/test').Page} page
 * @param {string} avatarId
 */
async function switchPersona(page, avatarId) {
    await page.evaluate(async (avatarId) => {
        const { setUserAvatar } = await import('/scripts/personas.js');
        await setUserAvatar(avatarId);
    }, avatarId);
}

test.describe('provisional greeting rerender', () => {
    test.beforeEach(testSetup.awaitST);

    test('shows an edit matching a stored first message outside the loaded window', async ({ page }) => {
        const name = 'ProvCollideOut';
        const [g0, a] = ['Zero', 'Alpha'];
        const avatar = await createCharacter(page, name, [g0, a]);
        const storedTexts = Array.from({ length: 60 }, (_, i) => `Stored ${i}`);
        const storedIds = await storeFirstMessages(page, avatar, name, storedTexts);
        const target = storedTexts[30];
        expect(storedIds).toHaveLength(60);
        const storedBefore = await fetchFirstMessageSwipes(page, avatar);
        expect(storedBefore.stored).toBe(60);

        await openCharacter(page, avatar);
        expect(await firstMessageState(page)).toMatchObject({ length: 1, mes: storedTexts[0], node_id: storedIds[0], index: 2, count: 62 });

        await showSwipe(page, 1, a);
        const showing = await firstMessageState(page);
        expect(showing.node_id.startsWith('card:')).toBe(true);
        expect(showing.index).toBe(1);

        const writes = recordChatWrites(page);
        await openGreetingsPopup(page, 2);
        await popupEdit(page, 1, target);

        await expect.poll(async () => (await firstMessageState(page)).node_id, { timeout: 10000 }).toBe(storedIds[30]);
        expect(await firstMessageState(page)).toEqual({ length: 1, mes: target, node_id: storedIds[30], index: 1, count: 61 });
        await expect(page.locator('#chat .mes[mesid="0"] .mes_text')).toHaveText(target);
        await expect(page.locator('#chat .mes[mesid="0"] .swipes-counter')).toHaveText('2\u200b/\u200b61');

        expect(writes).toEqual([]);
        const storedAfter = await fetchFirstMessageSwipes(page, avatar);
        const rows = (/** @type {any} */ swipeList) => swipeList.swipes.filter(x => x.node_id).map(x => `${x.node_id} ${x.mes}`).sort();
        expect(rows(storedAfter)).toEqual(rows(storedBefore));
    });
});

test.describe('persona switch and message 0', () => {
    test.beforeEach(testSetup.awaitST);
    test.beforeEach(async ({ page }) => awaitAppReady(page));

    test('rerenders a provisional solo greeting with the new persona', async ({ page }) => {
        const first = await createPersona(page, 'PersonaFirst');
        const second = await createPersona(page, 'PersonaSecond');
        await switchPersona(page, first);

        const avatar = await createCharacter(page, 'PersonaProv', ['Hello {{user}}!']);
        await openCharacter(page, avatar);
        expect((await firstMessageState(page)).node_id.startsWith('card:')).toBe(true);
        await expect(page.locator('#chat .mes[mesid="0"] .mes_text')).toHaveText('Hello PersonaFirst!');

        await switchPersona(page, second);
        await expect(page.locator('#chat .mes[mesid="0"] .mes_text')).toHaveText('Hello PersonaSecond!');
        expect((await firstMessageState(page)).mes).toBe('Hello {{user}}!');
    });

    test('keeps the stored persona for a solo chat with a reply', async ({ page }) => {
        const first = await createPersona(page, 'PersonaFirst');
        const second = await createPersona(page, 'PersonaSecond');
        await switchPersona(page, first);

        const avatar = await createCharacter(page, 'PersonaStored', ['Hello {{user}}!']);
        await openCharacter(page, avatar);
        await page.evaluate(async () => {
            // @ts-ignore
            const commands = stTest.context().SlashCommandParser.commands;
            await commands['send'].callback({}, 'a reply');
        });
        await expect.poll(async () => {
            const state = await firstMessageState(page);
            return state.length === 2 && !state.node_id.startsWith('card:');
        }, { timeout: 10000 }).toBe(true);
        await expect(page.locator('#chat .mes[mesid="0"] .mes_text')).toHaveText('Hello PersonaFirst!');

        await switchPersona(page, second);
        await expect(page.locator('#chat .mes[mesid="0"] .mes_text')).toHaveText('Hello PersonaFirst!');
    });

    test('keeps the edit-time persona for an edited group message 0', async ({ page }) => {
        const first = await createPersona(page, 'PersonaFirst');
        const second = await createPersona(page, 'PersonaSecond');
        await switchPersona(page, first);

        const avatar = await createCharacter(page, 'PersonaGroupMember', ['Plain greeting']);
        const groupId = await page.evaluate(async ({ avatar, name }) => {
            // @ts-ignore
            const ctx = stTest.context();
            const response = await fetch('/api/groups/create', { method: 'POST', headers: ctx.getRequestHeaders(), body: JSON.stringify({ name, members: [avatar] }) });
            const data = await response.json();
            const { openGroupById } = await import('/scripts/group-chats.js');
            await openGroupById(String(data.id));
            return String(data.id);
        }, { avatar, name: 'PersonaGroup' });
        expect(groupId).not.toBe('');

        await page.evaluate(async () => {
            const { ensureFirstMessageRow } = await import('/scripts/chat-store.js');
            await ensureFirstMessageRow(0);
        });
        await expect.poll(async () => {
            const state = await firstMessageState(page);
            return typeof state.node_id === 'string' && !state.node_id.startsWith('card:');
        }, { timeout: 10000 }).toBe(true);
        await expect(page.locator('#chat .mes[mesid="0"] .mes_text')).toHaveText('Plain greeting');

        const editResponse = page.waitForResponse(response => new URL(response.url()).pathname === '/api/chats/message/edit', { timeout: 15000 });
        await page.evaluate(async () => {
            const { updateMessage, chatOpEdit } = await import('/scripts/chat-store.js');
            const { updateMessageBlock } = await import('/script.js');
            const { chat } = await import('/scripts/chat-state.js');
            updateMessage(0, { mes: 'Hello {{user}}!' });
            updateMessageBlock(0, chat[0]);
            await chatOpEdit(0);
        });
        expect((await editResponse).ok()).toBe(true);
        await expect(page.locator('#chat .mes[mesid="0"] .mes_text')).toHaveText('Hello PersonaFirst!');

        await switchPersona(page, second);
        await expect(page.locator('#chat .mes[mesid="0"] .mes_text')).toHaveText('Hello PersonaFirst!');
    });
});
