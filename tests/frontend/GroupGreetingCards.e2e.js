import { test, expect } from './fixtures.js';
import { openInfoTab, testSetup } from './frontent-test-utils.js';

if (process.env.PLAYWRIGHT_CHROME_PATH) {
    test.use({ launchOptions: { executablePath: process.env.PLAYWRIGHT_CHROME_PATH } });
}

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
        // @ts-ignore
        return { mes: m.mes, original_avatar: m.original_avatar, swipe_id: stTest.context().siblingsOf(m).index };
    });
}

/**
 * Swipes the first message to `swipeId`, and answers what the page asked the server to go to
 * @param {import('@playwright/test').Page} page
 * @param {number} swipeId
 */
async function swipeTo(page, swipeId) {
    const told = page.waitForRequest(r => new URL(r.url()).pathname === '/api/chats/message/select', { timeout: 10000 });
    await page.evaluate(async (swipeId) => {
        const { swipe } = await import('/script.js');
        const { SWIPE_DIRECTION, SWIPE_SOURCE } = await import('/scripts/constants.js');
        // @ts-ignore
        const current = stTest.context().siblingsOf(stTest.context().chat[0]).index;
        await swipe(null, swipeId > current ? SWIPE_DIRECTION.RIGHT : SWIPE_DIRECTION.LEFT, { source: SWIPE_SOURCE.SWIPE_PICKER, forceMesId: 0, forceSibling: await (await import('/scripts/node-navigation.js')).siblingNameAt(0, swipeId) });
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
    const hint = page.locator('#chat .mes[mesid="0"] .extraMesButtonsHint');
    if (await hint.isVisible()) await hint.click();
    await show.click();
}

/**
 * The character editor page is shown on the character's greeting
 * @param {import('@playwright/test').Page} page
 * @param {string} name
 * @param {number} number the greeting's, from 1
 * @param {string} text
 */
async function expectEditorOn(page, name, number, text) {
    const editor = page.locator('.page-tab[data-page="character"]:not([hidden]) .character-editor-page');
    await expect(editor.locator('.character-editor-name')).toHaveText(name, { timeout: 10000 });
    await expect(editor.locator('.character-editor-tab[data-tab="greeting"]')).toHaveAttribute('aria-selected', 'true');
    await expect(editor.locator('.character-editor-greeting-number')).toHaveValue(String(number));
    await expect(editor.locator('.character-editor-greeting:not([hidden]) .cm-content')).toHaveText(text);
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
        const ann = ['Ann zero', 'Ann one'];
        const bo = ['Bo zero', 'Bo one'];
        const annAvatar = await createCharacter(page, 'InfoAnn', ann);
        const boAvatar = await createCharacter(page, 'InfoBo', bo);
        await openNewGroup(page, 'GroupInfo', [annAvatar, boAvatar]);
        await swipeTo(page, 3);

        await showInCharacterInfo(page);
        await expectEditorOn(page, 'InfoBo', 2, bo[1]);

        // The character panel's pager, on the member's greeting, until "Use in chat" moves to the chat's menu
        await page.evaluate(async (avatar) => {
            const { select_selected_character } = await import('/script.js');
            const { setCharacterId } = await import('/scripts/character-store.js');
            setCharacterId(avatar);
            select_selected_character(avatar);
        }, boAvatar);
        await openInfoTab(page, 'greeting');
        await page.locator('.greeting-pager-input').fill('2');
        await page.locator('.greeting-pager-input').press('Enter');
        await expect(page.locator('#greeting_field')).toHaveValue(bo[1], { timeout: 10000 });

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
