import { test, expect } from './fixtures.js';
import { createCharacters, createPersona, inPersonasPage, personaCell, storedCharacter, testSetup } from './frontent-test-utils.js';
import { deleteWorld, makeWorld, openCharacterBook, storedEntry, worldsPane } from './worlds.js';

/**
 * Renames the open world via its World name button.
 * @param {import('@playwright/test').Page} page
 * @param {string} name
 */
async function renameCurrentWorld(page, name) {
    const pane = worldsPane(page);
    await pane.getByRole('button', { name: 'World name' }).click();
    await page.keyboard.press('Control+A');
    await page.keyboard.type(name);
    await page.keyboard.press('Enter');
    await expect(pane.locator('h1.wb-landing-name')).toHaveText(name);
}

test.describe('world links', () => {
    test.beforeEach(testSetup.awaitST);

    test('renaming a world keeps a character and a persona linked to it; deleting it unlinks them', async ({ page }) => {
        const before = 'Linked';
        const after = 'Renamed';
        await makeWorld(page, before);
        const [character] = await createCharacters(page, ['Linker'], { fields: { extensions: { world: before } } });
        const world = async () => (await storedCharacter(page, character)).data.extensions?.world || null;
        expect(await world()).toBe(before);
        const persona = await createPersona(page, 'Linked persona');
        const lore = (/** @type {import('@playwright/test').Locator} */ personas) => personas.getByRole('combobox', { name: 'Persona Lore', exact: true });
        await inPersonasPage(page, async (personas) => {
            await personaCell(personas, persona).click();
            await expect(personaCell(personas, persona)).toHaveAttribute('aria-current', 'true');
            await lore(personas).fill(before);
            await page.locator(`[id="${await lore(personas).getAttribute('aria-controls')}"]`).getByRole('option', { name: before, exact: true }).click();
            await expect(lore(personas)).toHaveValue(before);
        });

        await renameCurrentWorld(page, after);
        await expect.poll(world).toBe(after);
        await expect.poll(() => inPersonasPage(page, personas => lore(personas).inputValue())).toBe(after);

        await deleteWorld(page, after);
        await expect.poll(world).toBeNull();
        await expect.poll(() => inPersonasPage(page, personas => lore(personas).inputValue())).not.toBe(after);
    });

    test('edits an entry of a character\'s own lorebook', async ({ page }) => {
        const [character] = await createCharacters(page, ['Keeper'], { fields: {
            character_book: { name: 'Keeper book', extensions: {}, entries: [{ id: 0, keys: ['lighthouse'], content: 'The keeper is Ida.', enabled: true, insertion_order: 0, extensions: {} }] },
        } });
        await openCharacterBook(page, character);
        const pane = worldsPane(page);
        await expect(pane.locator('h1.wb-landing-name')).toHaveText('Keeper book');
        await pane.locator('.wb-card-open', { hasText: 'The keeper is Ida.' }).click();
        await pane.getByRole('textbox', { name: 'Content' }).dblclick();
        await pane.locator('.cm-content').click();
        await page.keyboard.press('Control+End');
        await page.keyboard.type(' She trims the wick.');
        await page.keyboard.press('Escape');
        await expect.poll(async () => (await storedEntry(page, 'Keeper book', 0)).content).toBe('The keeper is Ida. She trims the wick.');
    });
});
