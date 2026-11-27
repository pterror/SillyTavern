import { test, expect } from './fixtures.js';
import { testSetup } from './frontent-test-utils.js';

if (process.env.PLAYWRIGHT_CHROME_PATH) {
    test.use({ launchOptions: { executablePath: process.env.PLAYWRIGHT_CHROME_PATH } });
}

const stamp = () => `${Date.now()}-${Math.floor(Math.random() * 1e6)}`;

/**
 * @param {import('@playwright/test').Page} page
 * @param {string} name
 * @param {string[]} greetings the first is the default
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
        return (await response.text()).trim();
    }, { name, greetings });
}

/**
 * @param {import('@playwright/test').Page} page
 * @param {string} groupId
 */
async function openGroup(page, groupId) {
    await page.evaluate(async (groupId) => {
        // @ts-ignore
        await stTest.context().getCharacters();
        const { openGroupById } = await import('/scripts/group-chats.js');
        await openGroupById(groupId);
    }, groupId);
    await expect(page.locator('#chat .mes[mesid="0"]')).toHaveCount(1, { timeout: 10000 });
}

/**
 * @param {import('@playwright/test').Page} page
 * @param {string} name
 * @param {string[]} members
 * @returns {Promise<string>}
 */
async function openNewGroup(page, name, members) {
    const id = await page.evaluate(async ({ name, members }) => {
        // @ts-ignore
        const ctx = stTest.context();
        const response = await fetch('/api/groups/create', { method: 'POST', headers: ctx.getRequestHeaders(), body: JSON.stringify({ name, members }) });
        if (!response.ok) throw new Error(`group create failed: ${response.status}`);
        return String((await response.json()).id);
    }, { name, members });
    await openGroup(page, id);
    return id;
}

/**
 * @param {import('@playwright/test').Page} page
 */
async function firstMessage(page) {
    return page.evaluate(() => {
        // @ts-ignore
        const m = stTest.context().chat[0];
        return { mes: m.mes, original_avatar: m.original_avatar, swipe_id: m.swipe_id, swipes: [...m.swipes] };
    });
}

/**
 * Swipes the first message to `swipeId`, and answers what the page asked the server to remember
 * @param {import('@playwright/test').Page} page
 * @param {number} swipeId
 */
async function swipeTo(page, swipeId) {
    const told = page.waitForRequest(r => new URL(r.url()).pathname === '/api/chats/first-message/choose', { timeout: 10000 });
    await page.evaluate(async (swipeId) => {
        const { swipe } = await import('/script.js');
        const { SWIPE_DIRECTION, SWIPE_SOURCE } = await import('/scripts/constants.js');
        // @ts-ignore
        const current = stTest.context().chat[0].swipe_id ?? 0;
        await swipe(null, swipeId > current ? SWIPE_DIRECTION.RIGHT : SWIPE_DIRECTION.LEFT, { source: SWIPE_SOURCE.SWIPE_PICKER, forceMesId: 0, forceSwipeId: swipeId });
    }, swipeId);
    const request = await told;
    expect((await request.response())?.ok()).toBe(true);
    await expect.poll(async () => (await firstMessage(page)).swipe_id, { timeout: 10000 }).toBe(swipeId);
    return request.postDataJSON();
}

/**
 * Clicks "Show in character info" in the first message's menu, as a user does
 * @param {import('@playwright/test').Page} page
 */
async function showInCharacterInfo(page) {
    const show = page.locator('#chat .mes[mesid="0"] .mes_show_greeting');
    await expect(show).not.toHaveClass(/disabled/, { timeout: 10000 });
    await page.locator('#chat .mes[mesid="0"]').hover();
    await page.locator('#chat .mes[mesid="0"] .extraMesButtonsHint').click();
    const showResponse = page.waitForResponse(r => new URL(r.url()).pathname === '/api/characters/greetings/select', { timeout: 10000 });
    await show.click();
    expect((await showResponse).ok()).toBe(true);
}

/**
 * The character editor is shown, and nothing covers its greeting pager
 * @param {import('@playwright/test').Page} page
 */
async function expectEditorInFront(page) {
    await expect(page.locator('#char-info-panel')).toBeVisible();
    await expect.poll(() => page.evaluate(() => {
        const use = document.querySelector('.greeting-pager-use');
        if (!use) return 'no pager';
        const box = use.getBoundingClientRect();
        const hit = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
        return hit?.closest('#char-info-panel') ? 'editor' : (hit?.closest('[id]')?.id ?? 'nothing');
    }), { timeout: 10000 }).toBe('editor');
}

/**
 * @param {import('@playwright/test').Page} page
 * @param {string} avatar
 * @param {string} text
 * @returns {Promise<number>} the id of the character's greeting with the text
 */
async function greetingId(page, avatar, text) {
    return page.evaluate(async ({ avatar, text }) => {
        // @ts-ignore
        const headers = stTest.context().getRequestHeaders();
        const card = await (await fetch('/api/characters/get', { method: 'POST', headers, body: JSON.stringify({ avatar_url: avatar }) })).json();
        return card.card_greetings.ids[card.card_greetings.texts.indexOf(text)];
    }, { avatar, text });
}

test.describe('group chat greeting cards', () => {
    test.beforeEach(testSetup.awaitST);

    test('shows and reuses a member\'s greeting by its id', async ({ page }) => {
        const s = stamp();
        const ann = [`Ann zero ${s}`, `Ann one ${s}`];
        const bo = [`Bo zero ${s}`, `Bo one ${s}`];
        const annAvatar = await createCharacter(page, `InfoAnn-${s}`, ann);
        const boAvatar = await createCharacter(page, `InfoBo-${s}`, bo);
        await openNewGroup(page, `GroupInfo-${s}`, [annAvatar, boAvatar]);
        await swipeTo(page, 3);
        await expect(page.locator('#right-nav-panel')).not.toHaveClass(/openDrawer/);

        await showInCharacterInfo(page);
        await expect(page.locator('#greeting_field')).toHaveValue(bo[1], { timeout: 10000 });
        await expect(page.locator('.greeting-pager-input')).toHaveValue('2');
        await expectEditorInFront(page);
        await expect(page.locator('#right-nav-panel')).not.toHaveClass(/openDrawer/);

        await swipeTo(page, 0);
        expect((await firstMessage(page)).original_avatar).toBe(annAvatar);
        const use = page.locator('.greeting-pager-use');
        await expect(use).not.toHaveClass(/disabled/);
        const used = page.waitForRequest(r => new URL(r.url()).pathname === '/api/chats/first-message/use-greeting', { timeout: 10000 });
        await use.click();
        const request = await used;
        expect((await request.response())?.ok()).toBe(true);
        const sent = request.postDataJSON();
        expect(sent).toMatchObject({ avatar_url: boAvatar, greeting_id: await greetingId(page, boAvatar, bo[1]), expected_hash: expect.any(Number) });
        expect(sent).not.toHaveProperty('position');
        await expect.poll(async () => (await firstMessage(page)).mes, { timeout: 10000 }).toBe(bo[1]);
        expect((await firstMessage(page)).original_avatar).toBe(boAvatar);
    });
});
