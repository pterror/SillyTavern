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
    await expect(page.locator('#chat .mes[mesid="0"]')).toHaveCount(1);
}

/**
 * @param {import('@playwright/test').Page} page
 * @param {string} avatar
 */
async function storedFirstMessages(page, avatar) {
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
 */
async function firstMessage(page) {
    return page.evaluate(() => {
        // @ts-ignore
        const m = stTest.context().chat[0];
        return { mes: m.mes, node_id: m.node_id, swipes: [...m.swipes] };
    });
}

const stamp = () => `${Date.now()}-${Math.floor(Math.random() * 1e6)}`;

test.describe('card greeting edit in chat', () => {
    test.beforeEach(testSetup.awaitST);

    test('stores the edit as a first message and keeps offering the card greeting', async ({ page }) => {
        const s = stamp();
        const g = [`Zero ${s}`, `One ${s}`, `Two ${s}`];
        const avatar = await createCharacter(page, `ChatEditsFirstMessage-${s}`, g);
        await openCharacter(page, avatar);
        expect((await firstMessage(page)).node_id.startsWith('card:')).toBe(true);

        const edited = `Zero edited in chat ${s}`;
        await page.locator('#chat .mes[mesid="0"] .mes_edit').click();
        await page.locator('.mes_editor .cm-content').fill(edited);
        await page.locator('#chat .mes[mesid="0"] .mes_edit_done').click();
        await expect(page.locator('#chat .mes[mesid="0"] .mes_text')).toHaveText(edited, { timeout: 10000 });

        await expect.poll(() => storedFirstMessages(page, avatar), { timeout: 10000 }).toEqual([
            { stored: false, mes: g[0] },
            { stored: true, mes: edited },
            { stored: false, mes: g[1] },
            { stored: false, mes: g[2] },
        ]);
        await expect.poll(async () => (await firstMessage(page)).swipes, { timeout: 10000 }).toEqual([g[0], edited, g[1], g[2]]);
        const now = await firstMessage(page);
        expect(now.mes).toBe(edited);
        expect(now.node_id.startsWith('card:')).toBe(false);

        await page.reload();
        await testSetup.awaitST({ page });
        await openCharacter(page, avatar);
        await expect(page.locator('#chat .mes[mesid="0"] .mes_text')).toHaveText(edited, { timeout: 10000 });
        const reloaded = await firstMessage(page);
        expect(reloaded.node_id).toBe(now.node_id);
        expect(reloaded.swipes).toEqual([g[0], edited, g[1], g[2]]);
    });
});

/**
 * @param {import('@playwright/test').Page} page
 * @param {number} swipeId
 */
async function showFirstMessage(page, swipeId) {
    await page.evaluate(async (swipeId) => {
        const { swipe } = await import('/script.js');
        const { SWIPE_DIRECTION, SWIPE_SOURCE } = await import('/scripts/constants.js');
        // @ts-ignore
        const current = stTest.context().chat[0].swipe_id ?? 0;
        await swipe(null, swipeId > current ? SWIPE_DIRECTION.RIGHT : SWIPE_DIRECTION.LEFT, { source: SWIPE_SOURCE.SWIPE_PICKER, forceMesId: 0, forceSwipeId: swipeId });
    }, swipeId);
    await expect.poll(async () => (await firstMessage(page)).mes, { timeout: 10000 }).toBe((await firstMessage(page)).swipes[swipeId]);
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

/** @param {import('@playwright/test').Page} page */
const notices = page => page.evaluate(() => document.querySelector('#toast-container')?.textContent ?? '');

test.describe('unstored card greeting save', () => {
    test.beforeEach(testSetup.awaitST);
    test.afterEach(async ({ page }) => {
        await page.unrouteAll({ behavior: 'ignoreErrors' });
        await saveWhileTyping(page, false);
    });

    test('keeps autosaving into the first message its first save stored', async ({ page }) => {
        const s = stamp();
        const g = [`Zero ${s}`, `One ${s}`, `Two ${s}`];
        const avatar = await createCharacter(page, `TypingSaves-${s}`, g);
        await openCharacter(page, avatar);
        await showFirstMessage(page, 1);
        await saveWhileTyping(page, true);

        const stored = page.waitForResponse(r => new URL(r.url()).pathname === '/api/chats/message/select', { timeout: 10000 });
        await page.locator('#chat .mes[mesid="0"] .mes_edit').click();
        await page.locator('.mes_editor .cm-content').fill(`One edited ${s}`);
        expect((await stored).ok()).toBe(true);
        await expect.poll(async () => (await firstMessage(page)).node_id.startsWith('card:'), { timeout: 10000 }).toBe(false);
        const edited = page.waitForResponse(r => new URL(r.url()).pathname === '/api/chats/message/edit', { timeout: 10000 });
        await page.locator('.mes_editor .cm-content').fill(`One edited twice ${s}`);
        expect((await edited).ok()).toBe(true);
        await page.locator('#chat .mes[mesid="0"] .mes_edit_done').click();

        await expect(page.locator('#chat .mes[mesid="0"] .mes_text')).toHaveText(`One edited twice ${s}`, { timeout: 10000 });
        await expect.poll(() => storedFirstMessages(page, avatar), { timeout: 10000 }).toEqual([
            { stored: false, mes: g[0] },
            { stored: false, mes: g[1] },
            { stored: true, mes: `One edited twice ${s}` },
            { stored: false, mes: g[2] },
        ]);
        expect(await notices(page)).not.toContain('Not saved');
        const now = await firstMessage(page);
        expect(now.mes).toBe(`One edited twice ${s}`);
        expect(now.swipes).toEqual([g[0], g[1], `One edited twice ${s}`, g[2]]);

        await page.reload();
        await testSetup.awaitST({ page });
        await openCharacter(page, avatar);
        const reloaded = await firstMessage(page);
        expect(reloaded.node_id).toBe(now.node_id);
        expect(reloaded.swipes).toEqual([g[0], g[1], `One edited twice ${s}`, g[2]]);
    });

    test('saves text typed while the first message is being stored', async ({ page }) => {
        const s = stamp();
        const g = [`Zero ${s}`, `One ${s}`];
        const avatar = await createCharacter(page, `TypedMeanwhile-${s}`, g);
        await openCharacter(page, avatar);
        await saveWhileTyping(page, true);
        /** @type {() => void} */
        let respond = () => {};
        const responded = new Promise(resolve => { respond = () => resolve(undefined); });
        let selectSent = false;
        await page.route('**/api/chats/message/select', async route => {
            selectSent = true;
            await responded;
            await route.continue();
        });

        await page.locator('#chat .mes[mesid="0"] .mes_edit').click();
        await page.locator('.mes_editor .cm-content').fill(`Zero edited ${s}`);
        await expect.poll(() => selectSent, { timeout: 10000 }).toBe(true);
        await page.locator('.mes_editor .cm-content').fill(`Zero edited more ${s}`);
        await page.locator('#chat .mes[mesid="0"] .mes_edit_done').click();
        respond();

        await expect.poll(() => storedFirstMessages(page, avatar), { timeout: 10000 }).toEqual([
            { stored: false, mes: g[0] },
            { stored: true, mes: `Zero edited more ${s}` },
            { stored: false, mes: g[1] },
        ]);
        await expect.poll(async () => (await firstMessage(page)).swipes, { timeout: 10000 }).toEqual([g[0], `Zero edited more ${s}`, g[1]]);
        await expect(page.locator('#chat .mes[mesid="0"] .mes_text')).toHaveText(`Zero edited more ${s}`);
    });

    test('shows the card greeting with a notice when the store fails', async ({ page }) => {
        const s = stamp();
        const g = [`Zero ${s}`, `One ${s}`];
        const avatar = await createCharacter(page, `EditRefused-${s}`, g);
        await openCharacter(page, avatar);
        await page.route('**/api/chats/message/select', route => route.fulfill({ status: 500, contentType: 'application/json', body: '{"error":true}' }));

        await page.locator('#chat .mes[mesid="0"] .mes_edit').click();
        await page.locator('.mes_editor .cm-content').fill(`Zero edited ${s}`);
        await page.locator('#chat .mes[mesid="0"] .mes_edit_done').click();

        await expect.poll(() => notices(page), { timeout: 10000 }).toContain('Not saved');
        await expect(page.locator('#chat .mes[mesid="0"] .mes_text')).toHaveText(g[0]);
        const now = await firstMessage(page);
        expect(now.mes).toBe(g[0]);
        expect(now.swipes).toEqual(g);
        expect(now.node_id.startsWith('card:')).toBe(true);
        expect(await storedFirstMessages(page, avatar)).toEqual([
            { stored: false, mes: g[0] },
            { stored: false, mes: g[1] },
        ]);
    });
});

test.describe('/hide over an unstored greeting', () => {
    test.beforeEach(testSetup.awaitST);

    test('stores the first message as hidden across reload', async ({ page }) => {
        const s = stamp();
        const g = [`Zero ${s}`, `One ${s}`];
        const avatar = await createCharacter(page, `HideFirstMessage-${s}`, g);
        await openCharacter(page, avatar);
        expect((await firstMessage(page)).node_id.startsWith('card:')).toBe(true);

        await page.evaluate(async () => {
            // @ts-ignore
            await stTest.context().executeSlashCommandsWithOptions('/hide 0');
        });
        await expect(page.locator('#chat .mes[mesid="0"]')).toHaveAttribute('is_system', 'true');

        await expect.poll(() => storedFirstMessages(page, avatar), { timeout: 10000 }).toEqual([
            { stored: true, mes: g[0] },
            { stored: false, mes: g[1] },
        ]);

        await page.reload();
        await testSetup.awaitST({ page });
        await openCharacter(page, avatar);
        const reloaded = await page.evaluate(() => {
            // @ts-ignore
            const m = stTest.context().chat[0];
            return { mes: m.mes, is_system: m.is_system, node_id: m.node_id };
        });
        expect(reloaded.mes).toBe(g[0]);
        expect(reloaded.is_system).toBe(true);
        expect(reloaded.node_id.startsWith('card:')).toBe(false);
    });
});

test.describe('first message edited to a card greeting', () => {
    test.beforeEach(testSetup.awaitST);

    /**
     * @param {import('@playwright/test').Page} page
     * @param {string} text
     */
    async function editFirstMessage(page, text) {
        await page.locator('#chat .mes[mesid="0"] .mes_edit').click();
        await page.locator('.mes_editor .cm-content').fill(text);
        await page.locator('#chat .mes[mesid="0"] .mes_edit_done').click();
    }

    test('matches a macro greeting typed as on the card without storing', async ({ page }) => {
        const s = stamp();
        const g = [`Hi {{user}} ${s}`, `Bye {{char}} ${s}`, `Two ${s}`];
        const avatar = await createCharacter(page, `DedupeMacro-${s}`, g);
        await openCharacter(page, avatar);
        await editFirstMessage(page, g[1]);
        await expect.poll(async () => (await firstMessage(page)).swipes, { timeout: 10000 }).toEqual(g);
        expect((await firstMessage(page)).mes).toBe(g[1]);
        await expect.poll(() => notices(page), { timeout: 10000 }).toContain('same as swipe 2');
        expect((await firstMessage(page)).node_id.startsWith('card:')).toBe(true);
        expect(await storedFirstMessages(page, avatar)).toEqual([
            { stored: false, mes: g[0] },
            { stored: false, mes: g[1] },
            { stored: false, mes: g[2] },
        ]);
    });

    test('moves a stored first message to the matching greeting', async ({ page }) => {
        const s = stamp();
        const g = [`Zero ${s}`, `One ${s}`, `Two ${s}`];
        const avatar = await createCharacter(page, `DedupeStored-${s}`, g);
        await openCharacter(page, avatar);
        await editFirstMessage(page, `Own ${s}`);
        await expect.poll(async () => (await firstMessage(page)).swipes, { timeout: 10000 }).toEqual([g[0], `Own ${s}`, g[1], g[2]]);
        await editFirstMessage(page, g[1]);
        await expect.poll(async () => (await firstMessage(page)).node_id.startsWith('card:'), { timeout: 10000 }).toBe(true);
        expect((await firstMessage(page)).mes).toBe(g[1]);
        expect((await firstMessage(page)).swipes).toEqual([g[0], `Own ${s}`, g[1], g[2]]);
        await expect.poll(() => notices(page), { timeout: 10000 }).toContain('same as swipe 3');
        expect(await storedFirstMessages(page, avatar)).toEqual([
            { stored: false, mes: g[0] },
            { stored: true, mes: `Own ${s}` },
            { stored: false, mes: g[1] },
            { stored: false, mes: g[2] },
        ]);
    });

    test('stores the matching greeting once with the conversation after it', async ({ page }) => {
        const s = stamp();
        const g = [`Zero ${s}`, `One ${s}`, `Two ${s}`];
        const own = `Own ${s}`;
        const avatar = await createCharacter(page, `DedupeCarried-${s}`, g);
        await openCharacter(page, avatar);
        await editFirstMessage(page, own);
        await expect.poll(async () => (await firstMessage(page)).swipes, { timeout: 10000 }).toEqual([g[0], own, g[1], g[2]]);
        const ownNode = (await firstMessage(page)).node_id;
        const conversation = [`How far is it? ${s}`, `Two days ${s}`];
        await page.evaluate(async ({ avatar, ownNode, conversation }) => {
            // @ts-ignore
            const context = stTest.context();
            const messages = conversation.map((mes, i) => ({ name: i === 0 ? 'User' : 'Bot', is_user: i === 0, mes, send_date: new Date().toISOString(), extra: {} }));
            const response = await fetch('/api/chats/message/append', { method: 'POST', headers: context.getRequestHeaders(), body: JSON.stringify({ avatar_url: avatar, after_node_id: ownNode, messages }) });
            if (!response.ok) throw new Error(`append failed: ${response.status}`);
            const { openCharacterChat, getCurrentChatId } = await import('/script.js');
            await openCharacterChat(getCurrentChatId());
        }, { avatar, ownNode, conversation });
        await expect(page.locator('#chat .mes')).toHaveCount(3, { timeout: 10000 });
        // @ts-ignore
        const texts = () => page.evaluate(() => stTest.context().chat.map(m => m.mes));

        const first = page.locator('#chat .mes[mesid="0"]');
        await first.locator('.mes_edit').dispatchEvent('click');
        await page.locator('.mes_editor .cm-content').fill(g[1]);
        await first.locator('.mes_edit_done').dispatchEvent('click');
        await expect.poll(async () => (await firstMessage(page)).node_id, { timeout: 10000 }).not.toBe(ownNode);
        const held = (await firstMessage(page)).node_id;
        expect(held.startsWith('card:')).toBe(false);
        await expect.poll(texts, { timeout: 10000 }).toEqual([g[1], ...conversation]);
        expect((await firstMessage(page)).swipes).toEqual([g[0], own, g[1], g[2]]);
        await expect.poll(() => notices(page), { timeout: 10000 }).toContain('same as swipe 3');
        expect(await storedFirstMessages(page, avatar)).toEqual([
            { stored: false, mes: g[0] },
            { stored: true, mes: own },
            { stored: true, mes: g[1] },
            { stored: false, mes: g[2] },
        ]);

        await page.reload();
        await testSetup.awaitST({ page });
        await openCharacter(page, avatar);
        await expect.poll(texts, { timeout: 10000 }).toEqual([g[1], ...conversation]);
        expect((await firstMessage(page)).node_id).toBe(held);
    });
});
