import { test, expect } from './fixtures.js';
import { testSetup, openCharacterManagementDrawer } from './frontent-test-utils.js';
import { bodyOf, greetingRow, greetingsList, openGreetingsList } from './swipes-list.js';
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
 * @param {{ avatar_url: string, position: number, [key: string]: unknown }} body an edit or a delete names the greeting
 *   stored at `position` now, sent by its id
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

const stamp = () => `${Date.now()}-${Math.floor(Math.random() * 1e6)}`;

test.describe('greeting list after a save', () => {
    test.beforeEach(testSetup.awaitST);

    /**
     * @param {import('@playwright/test').Page} page
     * @param {string} name
     * @param {boolean} popup
     */
    async function afterRemoteDelete(page, name, popup) {
        const s = stamp();
        const g = [`Zero ${s}`, `One ${s}`, `Two ${s}`, `Three ${s}`];
        const avatar = await createCharacter(page, `${name}-${s}`, g);
        await openCharacter(page, avatar);
        if (popup) await openGreetingsList(page, 4);
        await otherSessionOp(page, 'delete', { avatar_url: avatar, position: 3, expected_hash: hashGreetingText(g[3]) });
        return { s, g, avatar };
    }

    /**
     * @param {import('@playwright/test').Page} page
     * @param {string} avatar
     */
    async function expectPageMatchesServerList(page, avatar) {
        const stored = await storedModel(page, avatar);
        expect(await pageModel(page, avatar)).toEqual(stored);
        await expect(page.locator('.greeting-pager-total')).toHaveText(`/${stored.greetings.length}`);
    }

    test('resolves macros in the edited current greeting', async ({ page }) => {
        const name = `GreetingMacros-${stamp()}`;
        const avatar = await createCharacter(page, name, ['Hello']);
        await openCharacter(page, avatar);
        const text = 'Hi {{user}}, I am {{char}}.';
        expect(await page.evaluate(async text => (await import('/script.js')).saveGreetingField(text, { confirmed: true }), text)).toBe(true);
        await expect(page.locator('#chat .mes[mesid="0"] .mes_text')).toContainText(name);
        await expect(page.locator('#chat .mes[mesid="0"] .mes_text')).not.toContainText('{{');
    });

    test('shows another session\'s delete after a sidebar pager edit', async ({ page }) => {
        const { s, g, avatar } = await afterRemoteDelete(page, 'ServerListPager', false);
        const saved = await page.evaluate(async (text) => {
            const { saveGreetingField } = await import('/script.js');
            return saveGreetingField(text);
        }, `Zero edited ${s}`);
        expect(saved).toBe(true);
        expect(await storedModel(page, avatar)).toEqual({ greetings: [`Zero edited ${s}`, g[1], g[2]], defaultIndex: 0 });
        await expectPageMatchesServerList(page, avatar);
    });

    test('shows the stored default for a deleted greeting beyond the loaded window', async ({ page }) => {
        const s = stamp();
        const name = `SlotWindow-${s}`;
        const g = Array.from({ length: 14 }, (_, i) => `Greeting ${i} ${s}`);
        const avatar = await createCharacter(page, name, g);
        const stored = await page.evaluate(async ({ avatar, name, texts }) => {
            // @ts-ignore
            const headers = stTest.context().getRequestHeaders();
            const contents = texts.map((mes, i) => ({ name, is_user: false, is_system: false, send_date: Date.now(), mes, extra: { greeting_id: i } }));
            const selected = await fetch('/api/chats/message/select', { method: 'POST', headers, body: JSON.stringify({ avatar_url: avatar, first_message: { refs: ['opening'], messages: [contents[0]] } }) });
            if (!selected.ok) return false;
            const first = (await selected.json()).stored.find((/** @type {any} */ x) => x.ref === 'opening').node_id;
            const added = await fetch('/api/chats/message/swipe', { method: 'POST', headers, body: JSON.stringify({ avatar_url: avatar, sibling_node_id: first, contents: contents.slice(1) }) });
            return added.ok;
        }, { avatar, name, texts: g.slice(0, 13) });
        expect(stored).toBe(true);
        await openCharacter(page, avatar);
        const loaded = await page.evaluate(() => {
            // @ts-ignore
            return [...stTest.context().chat[0].swipes];
        });
        expect(loaded).toHaveLength(14);
        expect(loaded[12]).toBeNull();
        await page.evaluate(async () => {
            const { swipe } = await import('/script.js');
            const { SWIPE_DIRECTION, SWIPE_SOURCE } = await import('/scripts/constants.js');
            await swipe(null, SWIPE_DIRECTION.RIGHT, { source: SWIPE_SOURCE.SWIPE_PICKER, forceMesId: 0, forceSwipeId: 13 });
        });
        await expect(page.locator('#chat .mes[mesid="0"] .mes_text')).toHaveText(g[13], { timeout: 10000 });
        await otherSessionOp(page, 'delete', { avatar_url: avatar, position: 13, expected_hash: hashGreetingText(g[13]) });

        await expect(page.locator('#chat .mes[mesid="0"] .mes_text')).toHaveText(g[0], { timeout: 10000 });
        const firstMessage = await page.evaluate(() => {
            // @ts-ignore
            const m = stTest.context().chat[0];
            return { mes: m.mes, swipe_id: m.swipe_id };
        });
        expect(firstMessage).toEqual({ mes: g[0], swipe_id: 0 });
    });

    test('keeps typed text and targets its own greeting while the list moves', async ({ page }) => {
        const s = stamp();
        const g = [`Zero ${s}`, `One ${s}`, `Two ${s}`];
        const avatar = await createCharacter(page, `RowOwnHashFocused-${s}`, g);
        await openCharacter(page, avatar);
        await openGreetingsList(page, 3);
        const row = greetingRow(page, g[1]);
        await row.locator('.swipe-edit').click();
        const typed = `${g[1]} and more`;
        await row.locator('.swipe-editor .cm-content').fill(typed);
        await otherSessionOp(page, 'delete', { avatar_url: avatar, position: 0, expected_hash: hashGreetingText(g[0]) });
        await expect(greetingsList(page).locator('li.swipe')).toHaveCount(2, { timeout: 10000 });
        await expect(greetingRow(page, 0).locator('.swipe-editor .cm-content')).toHaveText(typed);
        const greetingResponse = page.waitForResponse(r => r.request().postDataJSON()?.type === 'swipes.greeting');
        await greetingRow(page, 0).getByRole('button', { name: 'Save' }).click();
        expect((await bodyOf(await greetingResponse)).ok).toBe(true);
        expect((await storedModel(page, avatar)).greetings).toEqual([typed, g[2]]);
        await expectPageMatchesServerList(page, avatar);
    });

});
