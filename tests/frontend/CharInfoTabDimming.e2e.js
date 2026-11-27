import { test, expect } from './fixtures.js';
import { testSetup, openCharacterManagementDrawer, openInfoTab } from './frontent-test-utils.js';

if (process.env.PLAYWRIGHT_CHROME_PATH) {
    test.use({ launchOptions: { executablePath: process.env.PLAYWRIGHT_CHROME_PATH } });
}

const stamp = () => `${Date.now()}-${Math.floor(Math.random() * 1e6)}`;

/**
 * @param {import('@playwright/test').Page} page
 */
async function awaitAppReady(page) {
    await page.evaluate(() => new Promise((resolve) => {
        // @ts-ignore
        const ctx = stTest.context();
        ctx.eventSource.once(ctx.eventTypes.APP_READY, resolve);
    }));
}

/**
 * @param {import('@playwright/test').Page} page
 * @param {Record<string, string>} values
 * @param {() => Promise<void>} body
 */
async function withCharacter(page, values, body) {
    const avatar = await page.evaluate(async ({ name, values }) => {
        // @ts-ignore
        const headers = stTest.context().getRequestHeaders({ omitContentType: true });
        const form = new FormData();
        form.set('ch_name', name);
        for (const [key, value] of Object.entries(values)) form.set(key, value);
        const response = await fetch('/api/characters/create', { method: 'POST', headers, body: form });
        if (!response.ok) throw new Error(`create failed: ${response.status}`);
        return response.text();
    }, { name: `TabDim-${stamp()}`, values });
    try {
        await openCharacterManagementDrawer(page);
        await page.evaluate(async (avatar) => {
            // @ts-ignore
            await stTest.context().getCharacters();
            const { selectCharacterByAvatar } = await import('/script.js');
            await selectCharacterByAvatar(avatar);
        }, avatar);
        await expect(page.locator('#avatar_url_pole')).toHaveValue(avatar, { timeout: 10000 });
        await body();
    } finally {
        await page.evaluate(async (avatar) => {
            // @ts-ignore
            const headers = stTest.context().getRequestHeaders();
            const response = await fetch('/api/characters/delete', { method: 'POST', headers, body: JSON.stringify({ avatar_url: avatar, delete_chats: true }) });
            if (!response.ok) throw new Error(`delete failed: ${response.status}`);
        }, avatar);
    }
}

/**
 * @param {import('@playwright/test').Page} page
 * @param {string} tab
 */
function heading(page, tab) {
    return page.locator(`#charInfoTabs > .tab-title:has(> input[value="${tab}"])`);
}

test.describe('character info tab dimming', () => {
    test.beforeEach(testSetup.awaitST);
    test.beforeEach(async ({ page }) => awaitAppReady(page));

    test('keeps the greetings tab bright while another greeting has text', async ({ page }) => {
        await withCharacter(page, { first_mes: 'Greeting' }, async () => {
            await openInfoTab(page, 'greeting');
            await expect(heading(page, 'greeting')).not.toHaveClass(/\btab-empty\b/);
            await page.locator('.greeting-pager-add').click();
            await expect(page.locator('#greeting_field')).toHaveValue('');
            await expect(heading(page, 'greeting')).not.toHaveClass(/\btab-empty\b/);
        });
    });
});
