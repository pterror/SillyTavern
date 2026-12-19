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
    await expect.poll(() => page.evaluate((avatar) => {
        // @ts-ignore
        const context = stTest.context();
        return context.characters[context.characterId]?.avatar === avatar && typeof context.chat[0]?.node_id === 'string';
    }, avatar), { timeout: 10000 }).toBe(true);
    await expect(page.locator('#chat .mes[mesid="0"]')).toHaveCount(1);
}

/** @param {import('@playwright/test').Page} page */
async function displayedText(page) {
    return page.evaluate(() => {
        // @ts-ignore
        return stTest.context().chat[0]?.mes;
    });
}

/**
 * @param {import('@playwright/test').Page} page
 * @param {number} swipeId
 * @param {string} text
 */
async function showSwipe(page, swipeId, text) {
    const told = page.waitForResponse(r => new URL(r.url()).pathname === '/api/chats/message/select', { timeout: 10000 });
    await page.evaluate(async (swipeId) => {
        const { swipe } = await import('/script.js');
        const { SWIPE_DIRECTION, SWIPE_SOURCE } = await import('/scripts/constants.js');
        // @ts-ignore
        const current = stTest.context().siblingsOf(stTest.context().chat[0]).index;
        const direction = swipeId > current ? SWIPE_DIRECTION.RIGHT : SWIPE_DIRECTION.LEFT;
        await swipe(null, direction, { source: SWIPE_SOURCE.SWIPE_PICKER, forceMesId: 0, forceSibling: await (await import('/scripts/node-navigation.js')).siblingNameAt(0, swipeId) });
    }, swipeId);
    await expect.poll(() => displayedText(page), { timeout: 10000 }).toBe(text);
    expect((await told).ok()).toBe(true);
}

/**
 * @param {import('@playwright/test').Page} page
 * @param {string} text
 */
async function swipeIndexOf(page, text) {
    return page.evaluate(async (text) => {
        // @ts-ignore
        const context = stTest.context();
        const response = await fetch('/api/chats/first-message/swipes', { method: 'POST', headers: context.getRequestHeaders(), body: JSON.stringify({ avatar_url: context.characterAvatar, offset: 0, limit: 100 }) });
        return (await response.json()).swipes.findIndex((/** @type {any} */ a) => a.mes === text);
    }, text);
}

/**
 * @param {import('@playwright/test').Page} page
 * @param {string} avatar
 */
async function firstMessageSwipes(page, avatar) {
    return page.evaluate(async (avatar) => {
        // @ts-ignore
        const headers = stTest.context().getRequestHeaders();
        const response = await fetch('/api/chats/first-message/swipes', { method: 'POST', headers, body: JSON.stringify({ avatar_url: avatar }) });
        return response.json();
    }, avatar);
}

test.describe('first message swipe selection', () => {
    test.beforeEach(testSetup.awaitST);

    test('keeps the chosen greeting across a character switch without storing a row', async ({ page }) => {
        const g = ['Zero', 'One', 'Two'];
        const avatar = await createCharacter(page, 'KeepA', g);
        const other = await createCharacter(page, 'KeepB', ['Other']);
        await openCharacter(page, avatar);
        await showSwipe(page, 2, g[2]);

        await openCharacter(page, other);
        await openCharacter(page, avatar);
        expect(await displayedText(page)).toBe(g[2]);
        await expect(page.locator('#chat .mes[mesid="0"] .mes_text')).toHaveText(g[2]);
        expect((await firstMessageSwipes(page, avatar)).stored).toBe(0);
    });

    test('keeps the chosen greeting after reload, including index 0', async ({ page }) => {
        const g = ['Zero', 'One', 'Two'];
        const avatar = await createCharacter(page, 'KeepC', g);
        await openCharacter(page, avatar);
        await showSwipe(page, 1, g[1]);

        await page.reload();
        await testSetup.awaitST({ page });
        await openCharacter(page, avatar);
        expect(await displayedText(page)).toBe(g[1]);

        await showSwipe(page, 0, g[0]);
        await page.reload();
        await testSetup.awaitST({ page });
        await openCharacter(page, avatar);
        expect(await displayedText(page)).toBe(g[0]);
    });

    test('keeps the chosen swipe across character switches after ensureFirstMessageRow', async ({ page }) => {
        const g = ['Zero', 'One', 'Two'];
        const avatar = await createCharacter(page, 'KeepD', g);
        const other = await createCharacter(page, 'KeepE', ['Other']);
        await openCharacter(page, avatar);
        await showSwipe(page, 2, g[2]);
        await page.evaluate(async () => {
            const { ensureFirstMessageRow } = await import('/scripts/chat-store.js');
            await ensureFirstMessageRow(0);
        });
        await expect.poll(async () => (await firstMessageSwipes(page, avatar)).stored).toBe(1);

        await openCharacter(page, other);
        await openCharacter(page, avatar);
        expect(await displayedText(page)).toBe(g[2]);

        await showSwipe(page, await swipeIndexOf(page, g[1]), g[1]);
        await openCharacter(page, other);
        await openCharacter(page, avatar);
        expect(await displayedText(page)).toBe(g[1]);

        await showSwipe(page, await swipeIndexOf(page, g[2]), g[2]);
        await openCharacter(page, other);
        await openCharacter(page, avatar);
        expect(await displayedText(page)).toBe(g[2]);
        expect((await firstMessageSwipes(page, avatar)).stored).toBe(1);
    });

});
