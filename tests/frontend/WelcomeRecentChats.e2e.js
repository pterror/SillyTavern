import { test, expect } from './fixtures.js';
import { testSetup, openCharacterManagementDrawer } from './frontent-test-utils.js';

if (process.env.PLAYWRIGHT_CHROME_PATH) {
    test.use({ launchOptions: { executablePath: process.env.PLAYWRIGHT_CHROME_PATH } });
}

/**
 * @param {import('@playwright/test').Page} page
 * @param {string} name
 */
async function createCharacter(page, name) {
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
 * @param {string} text
 */
async function speak(page, avatar, text) {
    await openCharacterManagementDrawer(page);
    await page.evaluate(async (avatar) => {
        // @ts-ignore
        await stTest.context().getCharacters();
        const { selectCharacterByAvatar } = await import('/script.js');
        await selectCharacterByAvatar(avatar);
    }, avatar);
    await expect(page.locator('#avatar_url_pole')).toHaveValue(avatar, { timeout: 10000 });
    await expect(page.locator('#chat .mes[mesid="0"]')).toHaveCount(1);
    await page.evaluate(async ({ avatar, text }) => {
        // @ts-ignore
        const context = stTest.context();
        const { ensureFirstMessageRow } = await import('/scripts/chat-store.js');
        const firstMessage = await ensureFirstMessageRow(0);
        const response = await fetch('/api/chats/message/append', {
            method: 'POST',
            headers: context.getRequestHeaders(),
            body: JSON.stringify({ avatar_url: avatar, after_node_id: firstMessage, messages: [{ name: 'User', is_user: true, mes: text, send_date: new Date().toISOString(), extra: {} }] }),
        });
        if (!response.ok) throw new Error(`append failed: ${response.status}`);
    }, { avatar, text });
}

test('loads older chats a page at a time', async ({ page }) => {
    test.setTimeout(120000);
    await testSetup.awaitST({ page });
    const avatars = [];
    for (let i = 0; i < 5; i++) {
        const avatar = await createCharacter(page, `Older${i}`);
        avatars.push(avatar);
        await speak(page, avatar, `said ${i}`);
    }
    await page.evaluate(async () => {
        const { accountStorage } = await import('/scripts/util/AccountStorage.js');
        accountStorage.setItem('recentChatsSettings', JSON.stringify({ maxDisplayed: 2, collapsedDisplayed: 1 }));
        await (await import('/script.js')).closeCurrentChat();
    });
    await page.locator('#rightNavDrawerIcon').click();
    await expect(page.locator('#right-nav-panel')).not.toHaveClass(/openDrawer/);
    const names = () => page.locator('#chat .welcomePanel .recentChat:not(.hidden)').evaluateAll(els => els.map(el => el.getAttribute('data-avatar')));
    const older = page.locator('#chat .welcomePanel button.loadOlderChats');
    await expect(page.locator('#chat .welcomePanel .recentChat')).toHaveCount(2, { timeout: 15000 });
    await expect(older).toBeHidden();
    await page.locator('#chat .welcomePanel button.showMoreChats').click();
    await expect(older).toBeVisible();
    expect(await names()).toEqual([avatars[4], avatars[3]]);

    await older.click();
    await expect.poll(names).toEqual([avatars[4], avatars[3], avatars[2], avatars[1]]);
    await older.click();
    await expect.poll(async () => (await names()).slice(0, 5)).toEqual([avatars[4], avatars[3], avatars[2], avatars[1], avatars[0]]);
});
