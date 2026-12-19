import { test, expect } from './fixtures.js';
import { testSetup } from './frontent-test-utils.js';
import { openCharacter } from './llamacpp-mock.js';

if (process.env.PLAYWRIGHT_CHROME_PATH) {
    test.use({ launchOptions: { executablePath: process.env.PLAYWRIGHT_CHROME_PATH } });
}

test('renameCharacter: updates name and {{char}} displays without redrawing other messages or list rows', async ({ page }) => {
    await testSetup.awaitST({ page });
    const [avatar] = await page.evaluate(async () => {
        // @ts-ignore
        const headers = stTest.context().getRequestHeaders({ omitContentType: true });
        const avatars = [];
        for (const name of ['Oldname', 'Keeper A', 'Keeper B']) {
            const form = new FormData();
            form.set('ch_name', name);
            form.set('first_mes', 'Hello from {{char}}.');
            avatars.push((await (await fetch('/api/characters/create', { method: 'POST', headers, body: form })).text()).trim());
        }
        return avatars;
    });
    await openCharacter(page, avatar);
    for (const text of ['plain words', 'talking to {{char}}', 'more plain words']) {
        // @ts-ignore
        await page.evaluate(async text => { await stTest.context().sendMessageAsUser(text); }, text);
    }
    await expect(page.locator('#chat .mes')).toHaveCount(4);
    await expect(page.locator('#chat .mes[mesid="2"] .mes_text [data-macro-name="char"]')).toHaveText('Oldname');

    await page.evaluate((avatar) => {
        const mark = (/** @type {string} */ selector) => [...document.querySelectorAll(selector)];
        window['__before'] = {
            messages: mark('#chat .mes'),
            plainTexts: mark('#chat .mes[mesid="1"] .mes_text > *, #chat .mes[mesid="3"] .mes_text > *'),
            rows: mark('.characters-page-rows [data-search-result-id]').filter(row => row.getAttribute('data-avatar') !== avatar),
        };
    }, avatar);
    /** @type {string[]} */
    const requests = [];
    page.on('request', request => requests.push(new URL(request.url()).pathname));

    expect(await page.evaluate(async () => (await import('/script.js')).renameCharacter('Newname', { silent: true }))).toBe(true);

    await expect(page.locator('#rm_button_selected_ch h2')).toHaveText('Newname');
    await expect(page.locator('#chat .mes[mesid="0"] .name_text')).toHaveText('Newname');
    await expect(page.locator('#chat .mes[mesid="0"] .mes_text [data-macro-name="char"]')).toHaveText('Newname');
    await expect(page.locator('#chat .mes[mesid="2"] .mes_text [data-macro-name="char"]')).toHaveText('Newname');
    const kept = await page.evaluate(() => {
        const { messages, plainTexts, rows } = window['__before'];
        const connected = (/** @type {Element[]} */ nodes) => nodes.every(node => node.isConnected);
        return { messages: connected(messages), plainTexts: plainTexts.length > 0 && connected(plainTexts), rows: rows.length > 0 && connected(rows) };
    });
    expect(kept).toEqual({ messages: true, plainTexts: true, rows: true });
    expect(requests.filter(path => path === '/api/characters/batch')).toEqual([]);
    expect(requests.filter(path => path === '/api/chats/open').length).toBeLessThanOrEqual(1);
});
