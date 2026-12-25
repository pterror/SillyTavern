import { test, expect } from './fixtures.js';
import { testSetup, openCharactersPage } from './frontent-test-utils.js';
import { openGreetingsList, rowAction, rowEditor, rowWithText, swipeRows } from './swipes-list.js';
import { cardToGreetingsModel } from '../../src/greeting-list.js';
import { hashGreetingText } from '../../src/greeting-ops.js';

if (process.env.PLAYWRIGHT_CHROME_PATH) {
    test.use({ launchOptions: { executablePath: process.env.PLAYWRIGHT_CHROME_PATH } });
}

/**
 * @param {import('@playwright/test').Page} page
 * @param {string} name
 * @param {string[]} greetings
 * @returns {Promise<string>}
 */
async function createCharacter(page, name, greetings, defaultAt = 0) {
    return page.evaluate(async ({ name, greetings, defaultAt }) => {
        // @ts-ignore
        const headers = stTest.context().getRequestHeaders({ omitContentType: true });
        const form = new FormData();
        form.set('ch_name', name);
        form.set('first_mes', greetings[defaultAt]);
        for (const text of greetings.filter((_, i) => i !== defaultAt)) form.append('alternate_greetings', text);
        form.set('extensions', JSON.stringify({ greeting_default_position: defaultAt }));
        const response = await fetch('/api/characters/create', { method: 'POST', headers, body: form });
        if (!response.ok) throw new Error(`create failed: ${response.status}`);
        return response.text();
    }, { name, greetings, defaultAt });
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
    await expect(page.locator('#chat .mes[mesid="0"]')).toHaveCount(1);
}

/**
 * @param {import('@playwright/test').Page} page
 * @param {string} avatar
 */
async function storedModel(page, avatar) {
    const card = await page.evaluate(async (avatar) => {
        // @ts-ignore
        const headers = stTest.context().getRequestHeaders();
        const response = await fetch('/api/characters/get', { method: 'POST', headers, body: JSON.stringify({ avatar_url: avatar }) });
        if (!response.ok) throw new Error(`get failed: ${response.status}`);
        return response.json();
    }, avatar);
    return cardToGreetingsModel(card);
}

/**
 * @param {import('@playwright/test').Page} page
 * @param {string} avatar
 */
async function pageModel(page, avatar) {
    const card = await page.evaluate((avatar) => {
        // @ts-ignore
        return JSON.parse(JSON.stringify(stTest.context().getCharacterByAvatar(avatar)));
    }, avatar);
    return cardToGreetingsModel(card);
}

/**
 * @param {import('@playwright/test').Page} page
 * @param {string} op
 * @param {{ avatar_url: string, position: number, [key: string]: unknown }} body request body; `position` is sent as the
 *   greeting_id currently stored there
 */
async function otherSessionOp(page, op, body) {
    const status = await page.evaluate(async ({ op, body }) => {
        // @ts-ignore
        const headers = stTest.context().getRequestHeaders();
        const card = await (await fetch('/api/characters/get', { method: 'POST', headers, body: JSON.stringify({ avatar_url: body.avatar_url }) })).json();
        const { position, ...rest } = body;
        const sent = { ...rest, greeting_id: card.card_greetings.ids[position] };
        const response = await fetch(`/api/characters/greetings/${op}`, { method: 'POST', headers, body: JSON.stringify(sent) });
        return response.status;
    }, { op, body });
    expect(status).toBe(200);
}

test.describe('greeting list sync with /api/characters/greetings', () => {
    test.beforeEach(testSetup.awaitST);

    /**
     * @param {import('@playwright/test').Page} page
     * @param {string} avatar
     */
    async function expectPageMatchesServerList(page, avatar) {
        const stored = await storedModel(page, avatar);
        expect(await pageModel(page, avatar)).toEqual(stored);
        await expect(page.locator('.greeting-pager-total')).toHaveText(`/${stored.greetings.length}`);
    }

    test('keeps a row edit and saves it to its own greeting while an earlier one is deleted', async ({ page }) => {
        const g = ['Zero', 'One', 'Two'];
        const avatar = await createCharacter(page, 'RowOwnHashFocused', g);
        await openCharacter(page, avatar);
        await openGreetingsList(page, 3);
        const row = await rowWithText(page, g[1]);
        await rowAction(row, 'Edit');
        const typed = `${g[1]} and more`;
        await rowEditor(row).fill(typed);
        await otherSessionOp(page, 'delete', { avatar_url: avatar, position: 0, expected_hash: hashGreetingText(g[0]) });
        await expect(swipeRows(page)).toHaveCount(2, { timeout: 10000 });
        await expect(rowEditor(swipeRows(page).nth(0))).toHaveText(typed);
        await expect.poll(async () => (await storedModel(page, avatar)).greetings, { timeout: 10000 }).toEqual([typed, g[2]]);
        await expectPageMatchesServerList(page, avatar);
    });
});
