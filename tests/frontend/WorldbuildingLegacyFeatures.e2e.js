import { test, expect } from './fixtures.js';
import { storedCharacter, testSetup } from './frontent-test-utils.js';
import { makeCharacter, makeWorld, openCharacterBook, storedEntry, worldsPane } from './worlds.js';

const pane = (/** @type {import('@playwright/test').Page} */ page) => worldsPane(page);

test.describe('legacy lorebook features', () => {
    test.beforeEach(testSetup.awaitST);

    test('Character filter writes characterFilter in upstream format', async ({ page }) => {
        test.setTimeout(90_000);
        const who = 'Wren';
        const character = await makeCharacter(page, who);
        const name = 'Filtered';
        await makeWorld(page, name, { 0: { uid: 0, key: ['lamp'], comment: 'Lamp', content: 'A lamp.', displayIndex: 0 } });
        await pane(page).locator('.wb-card-open', { hasText: 'Lamp' }).click();
        await pane(page).getByRole('button', { name: 'Entry settings' }).click();
        const sentence = pane(page).getByRole('dialog', { name: 'Entry settings' });
        await sentence.getByRole('button', { name: 'Add setting' }).click();
        await sentence.locator('.wb-choice', { hasText: 'Character filter' }).click();
        await sentence.getByRole('textbox', { name: 'Character or tag' }).fill(who.slice(0, 8));
        await sentence.getByRole('option', { name: who }).click();
        await expect(sentence.locator('.wb-filter')).toContainText(`Only for ${who}`);
        const stem = (await storedCharacter(page, character)).avatar.replace(/\.[^.]+$/, '');
        await expect.poll(async () => (await storedEntry(page, name, 0)).characterFilter).toEqual({ isExclude: false, names: [stem], tags: [] });
        await sentence.getByRole('button', { name: 'Only for' }).click();
        await sentence.getByRole('option', { name: 'All except these characters' }).click();
        await expect.poll(async () => (await storedEntry(page, name, 0)).characterFilter.isExclude).toBe(true);
        await sentence.getByRole('button', { name: `Remove ${who}` }).click();
        await expect.poll(async () => (await storedEntry(page, name, 0)).characterFilter.names).toEqual([]);
        await page.keyboard.press('Escape');
    });

    test('a character\'s own lorebook can be deleted', async ({ page }) => {
        const character = await makeCharacter(page, 'Keeper', {
            character_book: { name: 'Keeper book', extensions: {}, entries: [{ id: 0, keys: ['lighthouse'], content: 'The keeper is Ida.', enabled: true, insertion_order: 0, extensions: {} }] },
        });
        await openCharacterBook(page, character);
        await expect(pane(page).locator('h1.wb-landing-name')).toHaveText('Keeper book');
        await pane(page).getByRole('button', { name: 'Switch world' }).click();
        await pane(page).getByRole('menuitem', { name: 'Delete', exact: true }).click();
        await page.locator('dialog[open] .popup-button-ok').click();
        await expect(pane(page)).toHaveCount(0);
        await expect.poll(async () => (await storedCharacter(page, character)).data?.character_book ?? null).toBeNull();
    });
});
