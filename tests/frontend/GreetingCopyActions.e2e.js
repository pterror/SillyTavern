import { test, expect } from './fixtures.js';
import { testSetup, openCharactersPage, openInfoTab } from './frontent-test-utils.js';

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

/**
 * @param {import('@playwright/test').Page} page
 * @param {number} index
 */
function greetingRow(page, index) {
    return page.locator('dialog.swipes li.swipe').nth(index);
}

test.describe('dialog.swipes duplicate greetings', () => {
    test.beforeEach(testSetup.awaitST);

    test('keeps a duplicate edit or add open with .swipes-same, whose link selects the original', async ({ page }) => {
        const g = ['Zero', 'One', 'Two'];
        const avatar = await createCharacter(page, 'ListSame', g);
        await openCharacter(page, avatar);
        await openInfoTab(page, 'greeting');
        await page.locator('.open_alternate_greetings').click();
        const row = greetingRow(page, 2);
        await expect(row).toContainText(g[2], { timeout: 10000 });

        await row.locator('.swipe-edit').click();
        await row.locator('.swipe-editor .cm-content').fill(g[0]);
        await row.getByRole('button', { name: 'Save' }).click();
        const note = row.locator('.swipes-same');
        await expect(note).toHaveText('Same as greeting 1');
        await expect(row.locator('.swipe-editor .cm-content')).toHaveText(g[0]);
        await row.locator('.swipe-editor .cm-content').fill(`${g[0]}!`);
        await expect(note).toHaveCount(0);
        await row.locator('.swipe-editor .cm-content').fill(g[1]);
        await row.getByRole('button', { name: 'Save' }).click();
        await expect(note).toHaveText('Same as greeting 2');
        await note.locator('a').click();
        await expect(row.locator('.swipe-editor')).toHaveCount(0);
        await expect(row.locator('.swipe-text')).toHaveText(g[2]);
        await expect(greetingRow(page, 1)).toHaveClass(/selected/);

        const add = page.locator('dialog.swipes .swipes-add');
        await add.locator('textarea').fill(g[2]);
        await add.getByRole('button', { name: 'Add' }).click();
        await expect(add.locator('.swipes-same')).toHaveText('Same as greeting 3');
        await expect(add.locator('textarea')).toHaveValue(g[2]);
        await add.locator('.swipes-same a').click();
        await expect(add.locator('textarea')).toHaveValue('');
        await expect(greetingRow(page, 2)).toHaveClass(/selected/);
        await expect(page.locator('dialog.swipes li.swipe')).toHaveCount(3);
    });
});
