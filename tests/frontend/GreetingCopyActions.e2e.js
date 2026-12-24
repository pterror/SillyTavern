import { test, expect } from './fixtures.js';
import { actionAnswered } from './connection.js';
import { testSetup, openCharactersPage, openInfoTab } from './frontent-test-utils.js';
import { greetingsList, heldWarning, rowAction, rowEditor, rowText, swipeRows } from './swipes-list.js';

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
    await expect(page.locator('#chat .mes[mesid="0"]')).toHaveCount(1, { timeout: 10000 });
}

test.describe('swipe list duplicate greetings', () => {
    test.beforeEach(testSetup.awaitST);

    test('holds a duplicate edit or add with a warning, whose action shows the original', async ({ page }) => {
        const g = ['Zero', 'One', 'Two'];
        const avatar = await createCharacter(page, 'ListSame', g);
        await openCharacter(page, avatar);
        await openInfoTab(page, 'greeting');
        await page.locator('.open_alternate_greetings').click();
        const list = greetingsList(page);
        const row = swipeRows(page).nth(2);
        await expect(row).toContainText(g[2], { timeout: 10000 });
        const selected = list.getByRole('spinbutton', { name: 'Select by number' });

        await rowAction(row, 'Edit');
        await rowEditor(row).fill(g[0]);
        await expect(heldWarning(row)).toHaveText(/Not saved: the same as greeting 1\./);
        await expect(rowEditor(row)).toHaveText(g[0]);
        const stored = actionAnswered(page, 'swipes.write', payload => payload.text === `${g[0]}!`);
        await rowEditor(row).fill(`${g[0]}!`);
        await stored;
        await expect(heldWarning(row)).toHaveCount(0);
        await rowEditor(row).fill(g[1]);
        await expect(heldWarning(row)).toHaveText(/Not saved: the same as greeting 2\./);
        await row.getByRole('button', { name: 'Show greeting 2' }).click();
        await expect(row.locator('[data-kit=user-text-editor]')).toHaveCount(0);
        await expect(rowText(row)).toHaveText(`${g[0]}!`);
        await expect(selected).toHaveValue('2');

        await list.getByRole('button', { name: 'New greeting' }).click();
        const draft = list.locator('[data-kit=user-text-editor]');
        await draft.locator('.cm-content').fill(`${g[0]}!`);
        await expect(heldWarning(list).filter({ hasText: 'the same as greeting 3.' })).toHaveCount(1);
        await list.getByRole('button', { name: 'Show greeting 3' }).click();
        await expect(draft).toHaveCount(0);
        await expect(selected).toHaveValue('3');
        await expect(swipeRows(page)).toHaveCount(3);
    });
});
