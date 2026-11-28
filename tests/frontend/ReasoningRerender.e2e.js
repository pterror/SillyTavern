import { test, expect } from './fixtures.js';
import { testSetup, openCharacterManagementDrawer } from './frontent-test-utils.js';

if (process.env.PLAYWRIGHT_CHROME_PATH) {
    test.use({ launchOptions: { executablePath: process.env.PLAYWRIGHT_CHROME_PATH } });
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
        form.set('first_mes', 'Hello there.');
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

/** @param {import('@playwright/test').Page} page */
async function reopenChat(page) {
    await page.evaluate(async () => {
        // @ts-ignore
        const { reloadCurrentChat } = await import('/script.js');
        await reloadCurrentChat();
    });
}

async function replyState(page, avatar) {
    return page.evaluate(async (avatar) => {
        // @ts-ignore
        const context = stTest.context();
        const at = context.chat.findIndex(m => !m.is_user && m.mes?.includes('Two days'));
        const m = context.chat[at];
        const block = document.querySelector(`#chat .mes[mesid="${at}"]`);
        const response = await fetch('/api/chats/open', { method: 'POST', headers: context.getRequestHeaders(), body: JSON.stringify({ avatar_url: avatar }) });
        const stored = (await response.json()).messages.find(x => !x.is_user && String(x.mes).includes('Two days'));
        return {
            mes: m?.mes,
            reasoning: m?.extra?.reasoning,
            renderedReasoning: block?.querySelector('.mes_reasoning')?.textContent?.trim(),
            renderedText: block?.querySelector('.mes_text')?.textContent?.trim(),
            storedMes: stored?.mes,
            storedReasoning: stored?.extra?.reasoning,
        };
    }, avatar);
}

const WANT = {
    mes: 'Two days on foot.',
    reasoning: 'The road is long.',
    renderedReasoning: 'The road is long.',
    renderedText: 'Two days on foot.',
    storedMes: 'Two days on foot.',
    storedReasoning: 'The road is long.',
};

for (const autoParse of [true]) {
    test(`keeps a reply's reasoning across re-renders (auto-parse ${autoParse ? 'on' : 'off'})`, async ({ page }) => {
        await testSetup.awaitST({ page });
        const avatar = await createCharacter(page, 'Reasoner');
        await openCharacter(page, avatar);
        await expect(page.locator('#chat .mes')).toHaveCount(1);

        await page.evaluate(async ({ avatar, autoParse }) => {
            // @ts-ignore
            const context = stTest.context();
            context.powerUserSettings.reasoning.auto_parse = autoParse;
            const { ensureFirstMessageRow } = await import('/scripts/chat-store.js');
            const firstMessage = await ensureFirstMessageRow(0);
            const response = await fetch('/api/chats/message/append', {
                method: 'POST',
                headers: context.getRequestHeaders(),
                body: JSON.stringify({ avatar_url: avatar, after_node_id: firstMessage, messages: [
                    { name: 'User', is_user: true, mes: 'How far is it?', send_date: new Date().toISOString(), extra: {} },
                    { name: 'Bot', is_user: false, mes: 'Two days on foot.', send_date: new Date().toISOString(), extra: { reasoning: 'The road is long.', reasoning_type: 'parsed' } },
                ] }),
            });
            if (!response.ok) throw new Error(`append failed: ${response.status}`);
        }, { avatar, autoParse });
        await reopenChat(page);
        await expect(page.locator('#chat .mes')).toHaveCount(3);
        expect(await replyState(page, avatar)).toEqual(WANT);

        await page.evaluate(async () => {
            // @ts-ignore
            const context = stTest.context();
            const at = context.chat.findIndex(m => !m.is_user && m.mes?.includes('Two days'));
            const { updateMessageBlock } = await import('/script.js');
            updateMessageBlock(at, context.chat[at]);
        });
        await expect.poll(() => replyState(page, avatar)).toEqual(WANT);

        const user = page.locator('#chat .mes[mesid="1"]');
        await user.hover();
        await user.locator('.mes_edit').click({ force: true });
        await user.locator('.mes_editor .cm-content').fill('How far is the city?');
        await user.locator('.mes_edit_duplicate').click({ force: true });
        await expect(page.locator('#chat .mes')).toHaveCount(2, { timeout: 10000 });
        await expect.poll(() => page.evaluate(() => {
            // @ts-ignore
            const m = stTest.context().chat[1];
            return m.mes === 'How far is the city?' && typeof m.node_id === 'string' && !m.node_id.startsWith('card:');
        }), { timeout: 10000 }).toBe(true);
        await page.evaluate(async () => {
            const { swipe } = await import('/script.js');
            const { SWIPE_DIRECTION, SWIPE_SOURCE } = await import('/scripts/constants.js');
            await swipe(null, SWIPE_DIRECTION.LEFT, { source: SWIPE_SOURCE.SWIPE_PICKER, forceMesId: 1, forceSibling: await (await import('/scripts/node-navigation.js')).siblingNameAt(1, 0) });
        });
        await expect(page.locator('#chat .mes')).toHaveCount(3, { timeout: 10000 });
        await expect.poll(() => replyState(page, avatar)).toEqual(WANT);

        await page.reload();
        await testSetup.awaitST({ page });
        await openCharacter(page, avatar);
        await expect(page.locator('#chat .mes')).toHaveCount(3, { timeout: 10000 });
        await expect.poll(() => replyState(page, avatar)).toEqual(WANT);
    });
}
