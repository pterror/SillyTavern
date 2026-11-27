import { test, expect } from './fixtures.js';
import { testSetup, openCharacterManagementDrawer, openInfoTab } from './frontent-test-utils.js';

if (process.env.PLAYWRIGHT_CHROME_PATH) {
    test.use({ launchOptions: { executablePath: process.env.PLAYWRIGHT_CHROME_PATH } });
}

test.describe('Message text styles', () => {
    test.beforeEach(testSetup.awaitST);

    test('strips q quote marks in the character editor greeting preview', async ({ page }) => {
        const name = `MessageTextStyles-${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
        const avatar = await page.evaluate(async ({ name, greeting }) => {
            // @ts-ignore
            const headers = stTest.context().getRequestHeaders({ omitContentType: true });
            const form = new FormData();
            form.set('ch_name', name);
            form.set('first_mes', greeting);
            const response = await fetch('/api/characters/create', { method: 'POST', headers, body: form });
            if (!response.ok) throw new Error(`create failed: ${response.status}`);
            return response.text();
        }, { name, greeting: '"quoted" <q>tag q</q>' });
        try {
            await openCharacterManagementDrawer(page);
            await page.evaluate(async (avatar) => {
                // @ts-ignore
                await stTest.context().getCharacters();
                const { selectCharacterByAvatar } = await import('/script.js');
                await selectCharacterByAvatar(avatar);
            }, avatar);
            await expect(page.locator('#avatar_url_pole')).toHaveValue(avatar, { timeout: 10000 });
            await openInfoTab(page, 'greeting');

            const preview = page.locator('.field_preview[data-for="greeting_field"]');
            await expect(preview).toHaveClass(/\bmes_text\b/);
            await expect(preview.locator('q')).toHaveCount(2);

            const result = await preview.evaluate((el) => ({
                insideMes: el.closest('.mes') !== null,
                pseudo: [...el.querySelectorAll('q')].map(q => [
                    getComputedStyle(q, '::before').content,
                    getComputedStyle(q, '::after').content,
                ]),
            }));
            expect(result.insideMes).toBe(false);
            expect(result.pseudo).toEqual([['""', '""'], ['""', '""']]);
        } finally {
            await page.evaluate(async (avatar) => {
                // @ts-ignore
                const headers = stTest.context().getRequestHeaders();
                const response = await fetch('/api/characters/delete', { method: 'POST', headers, body: JSON.stringify({ avatar_url: avatar, delete_chats: true }) });
                if (!response.ok) throw new Error(`delete failed: ${response.status}`);
            }, avatar);
        }
    });
});
