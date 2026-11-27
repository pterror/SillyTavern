import { test, expect } from './fixtures.js';
import { testSetup, openCharacterManagementDrawer, openInfoTab, cardFieldEditor, fillCardField } from './frontent-test-utils.js';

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
 */
async function firstMessageState(page) {
    return page.evaluate(() => {
        // @ts-ignore
        const chat = stTest.context().chat;
        const m = chat[0];
        return {
            length: chat.length,
            mes: m?.mes,
            node_id: m?.node_id,
            swipe_id: m?.swipe_id,
            swipes: m?.swipes ? [...m.swipes] : undefined,
        };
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
        const current = stTest.context().chat[0].swipe_id ?? 0;
        const direction = swipeId > current ? SWIPE_DIRECTION.RIGHT : SWIPE_DIRECTION.LEFT;
        await swipe(null, direction, { source: SWIPE_SOURCE.SWIPE_PICKER, forceMesId: 0, forceSwipeId: swipeId });
    }, swipeId);
    await expect.poll(async () => (await firstMessageState(page)).mes, { timeout: 10000 }).toBe(text);
    await expect(page.locator('#chat .mes[mesid="0"] .mes_text')).toHaveText(text);
}

const stamp = () => `${Date.now()}-${Math.floor(Math.random() * 1e6)}`;

test.describe('provisional greeting edit', () => {
    test.beforeEach(testSetup.awaitST);

    test('keeps the greeting visible when confirming during autosave', async ({ page }) => {
        const previousAutoSave = await page.evaluate(async () => {
            const { power_user } = await import('/scripts/power-user.js');
            const previous = power_user.auto_save_msg_edits;
            power_user.auto_save_msg_edits = true;
            return previous;
        });
        try {
            const s = stamp();
            const [g0, g1, g2] = [`Zero ${s}`, `One ${s}`, `Two ${s}`];
            const avatar = await createCharacter(page, `ProvPagerOverlap-${s}`, [g0, g1, g2]);
            await openCharacter(page, avatar);
            await showSwipe(page, 1, g1);
            expect((await firstMessageState(page)).node_id.startsWith('card:')).toBe(true);

            /** @type {string[]} */
            const editTexts = [];
            /** @type {() => void} */
            let releaseFirst = () => {};
            const firstHeld = new Promise((resolveHeld) => {
                page.route('**/api/characters/greetings/edit', async (route) => {
                    editTexts.push(route.request().postDataJSON().text);
                    if (editTexts.length === 1) {
                        const response = await route.fetch();
                        const released = new Promise(resolve => { releaseFirst = () => resolve(undefined); });
                        resolveHeld(undefined);
                        await released;
                        await route.fulfill({ response });
                        return;
                    }
                    await route.continue();
                });
            });

            await openInfoTab(page, 'greeting');
            const textarea = page.locator('#greeting_field');
            await page.locator('.greeting-pager-next').click();
            await expect(page.locator('.greeting-pager-input')).toHaveValue('2');
            await expect(textarea).toHaveValue(g1);
            await page.locator('.field_edit_toggle[data-for="greeting_field"]').click();
            await expect(cardFieldEditor(page, 'greeting_field')).toBeVisible();

            const typed = `One edited ${s}`;
            const more = ' and more';
            const finalText = typed + more;

            const firstResponse = page.waitForResponse(response => new URL(response.url()).pathname === '/api/characters/greetings/edit', { timeout: 15000 });
            await fillCardField(page, 'greeting_field', typed);
            await firstHeld;
            expect(editTexts).toEqual([typed]);

            await page.keyboard.press('End');
            await page.keyboard.type(more);
            await expect(textarea).toHaveValue(finalText);
            await page.locator('.field_edit_done[data-for="greeting_field"]').click();

            releaseFirst();
            expect((await firstResponse).ok()).toBe(true);

            await expect.poll(async () => (await firstMessageState(page)).mes, { timeout: 10000 }).toBe(finalText);
            const after = await firstMessageState(page);
            expect(after.length).toBe(1);
            expect(after.swipe_id).toBe(1);
            expect(after.swipes).toEqual([g0, finalText, g2]);
            await expect(page.locator('#chat .mes[mesid="0"] .mes_text')).toHaveText(finalText);
        } finally {
            await page.evaluate(async (previous) => {
                const { power_user } = await import('/scripts/power-user.js');
                power_user.auto_save_msg_edits = previous;
            }, previousAutoSave);
        }
    });

});
