import { test, expect } from './fixtures.js';
import { testSetup } from './frontent-test-utils.js';
import { makeCharacter, makeWorld, storedEntry, worldsPane } from './worlds.js';

const pane = (/** @type {import('@playwright/test').Page} */ page) => worldsPane(page);

test.describe('legacy lorebook features', () => {
    test.beforeEach(testSetup.awaitST);

    test('Character filter writes characterFilter in upstream format', async ({ page }) => {
        test.setTimeout(90_000);
        const who = 'Wren';
        const avatar = await makeCharacter(page, who);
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
        const stem = avatar.replace(/\.[^.]+$/, '');
        await expect.poll(async () => (await storedEntry(page, name, 0)).characterFilter).toEqual({ isExclude: false, names: [stem], tags: [] });
        await sentence.getByRole('button', { name: 'Only for' }).click();
        await sentence.getByRole('option', { name: 'All except these characters' }).click();
        await expect.poll(async () => (await storedEntry(page, name, 0)).characterFilter.isExclude).toBe(true);
        await sentence.getByRole('button', { name: `Remove ${who}` }).click();
        await expect.poll(async () => (await storedEntry(page, name, 0)).characterFilter.names).toEqual([]);
        await page.keyboard.press('Escape');
    });

    test('Switch world > Remove from <character> deletes character_book', async ({ page }) => {
        const who = 'Keeper';
        const avatar = await makeCharacter(page, who, {
            character_book: { name: 'Keeper book', extensions: {}, entries: [{ id: 0, keys: ['lighthouse'], content: 'The keeper is Ida.', enabled: true, insertion_order: 0, extensions: {} }] },
        });
        await testSetup.awaitST({ page });
        await page.evaluate(async (avatar) => {
            const { selectCharacterByAvatar } = await import('/script.js');
            await selectCharacterByAvatar(avatar);
        }, avatar);
        await page.locator('#char-management-dropdown').selectOption({ label: 'View/Edit Embedded Lore' });
        await expect(pane(page).locator('h1.wb-landing-name')).toHaveText('Keeper book');
        await pane(page).getByRole('button', { name: 'Switch world' }).click();
        await pane(page).getByRole('menuitem', { name: `Remove from ${who}` }).click();
        await page.locator('dialog[open] .popup-button-ok').click();
        // The pane showed the removed embedded book, so it closes.
        await expect(pane(page)).toHaveCount(0);
        await expect.poll(() => page.evaluate(async (avatar) => {
            const { getRequestHeaders } = await import('/scripts/request-headers.js');
            const response = await fetch('/api/characters/get', { method: 'POST', headers: getRequestHeaders(), body: JSON.stringify({ avatar_url: avatar }) });
            return (await response.json()).data?.character_book ?? null;
        }, avatar)).toBeNull();
    });

});
