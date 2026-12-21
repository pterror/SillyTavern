import { test, expect } from './fixtures.js';
import { createPersona, inPersonasPage, personaCell, testSetup } from './frontent-test-utils.js';
import { deleteWorld, makeCharacter, makeWorld, worldsPane } from './worlds.js';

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

    test('rename updates character, chat and persona links', async ({ page }) => {
        const before = 'Linked';
        const after = 'Renamed';
        const avatar = await makeCharacter(page, 'Linker');
        await page.evaluate(async (avatar) => {
            const { selectCharacterByAvatar } = await import('/script.js');
            await selectCharacterByAvatar(avatar);
        }, avatar);
        await makeWorld(page, before);
        await page.evaluate(async (name) => {
            const { charUpdatePrimaryWorld, setChatWorld } = await import('/scripts/world-links.js');
            await charUpdatePrimaryWorld(name);
            await setChatWorld(name);
        }, before);
        const persona = await createPersona(page, 'Linked persona');
        await inPersonasPage(page, async (personas) => {
            await personaCell(personas, persona).click();
            await expect(personaCell(personas, persona)).toHaveAttribute('aria-current', 'true');
            const lore = personas.getByRole('combobox', { name: 'Persona Lore', exact: true });
            await lore.fill(before);
            await page.locator(`[id="${await lore.getAttribute('aria-controls')}"]`).getByRole('option', { name: before, exact: true }).click();
            await expect(lore).toHaveValue(before);
        });
        await renameCurrentWorld(page, after);
        await expect.poll(() => page.evaluate(async () => {
            const { chat_metadata } = await import('/scripts/chat-state.js');
            return [String($('#character_world').val()), chat_metadata.world_info];
        })).toEqual([after, after]);
        await expect.poll(() => inPersonasPage(page, personas => personas.getByRole('combobox', { name: 'Persona Lore', exact: true }).inputValue())).toBe(after);
        const stored = await page.evaluate(async (avatar) => {
            const { getRequestHeaders } = await import('/scripts/request-headers.js');
            const response = await fetch('/api/characters/get', { method: 'POST', headers: getRequestHeaders(), body: JSON.stringify({ avatar_url: avatar }) });
            return (await response.json()).data?.extensions?.world;
        }, avatar);
        expect(stored).toBe(after);
    });

    test('delete unlinks the world from character and chat', async ({ page }) => {
        const name = 'Gone';
        const avatar = await makeCharacter(page, 'Unlinker');
        await page.evaluate(async (avatar) => {
            const { selectCharacterByAvatar } = await import('/script.js');
            await selectCharacterByAvatar(avatar);
        }, avatar);
        await makeWorld(page, name);
        await page.evaluate(async (name) => {
            const { charUpdatePrimaryWorld, setChatWorld } = await import('/scripts/world-links.js');
            await charUpdatePrimaryWorld(name);
            await setChatWorld(name);
        }, name);
        await expect(page.locator('#world_button')).toHaveClass(/\bworld_set\b/);
        await deleteWorld(page, name);
        await expect(page.locator('#world_button')).not.toHaveClass(/\bworld_set\b/);
        await expect(page.locator('#world_button')).not.toHaveClass(/\bwarning\b/);
        await expect.poll(() => page.evaluate(async () => {
            const { chat_metadata } = await import('/scripts/chat-state.js');
            return [String($('#character_world').val()), chat_metadata.world_info ?? null];
        })).toEqual(['', null]);
    });

    test('View/Edit Embedded Lore edits character_book', async ({ page }) => {
        const avatar = await makeCharacter(page, 'Keeper', {
            character_book: { name: 'Keeper book', extensions: {}, entries: [{ id: 0, keys: ['lighthouse'], content: 'The keeper is Ida.', enabled: true, insertion_order: 0, extensions: {} }] },
        });
        await testSetup.awaitST({ page });
        await page.evaluate(async (avatar) => {
            const { selectCharacterByAvatar } = await import('/script.js');
            await selectCharacterByAvatar(avatar);
        }, avatar);
        await page.locator('#char-management-dropdown').selectOption({ label: 'View/Edit Embedded Lore' });
        const pane = worldsPane(page);
        await expect(pane.locator('h1.wb-landing-name')).toHaveText('Keeper book');
        await pane.locator('.wb-card-open', { hasText: 'The keeper is Ida.' }).click();
        await pane.getByRole('textbox', { name: 'Content' }).dblclick();
        await pane.locator('.cm-content').click();
        await page.keyboard.press('Control+End');
        await page.keyboard.type(' She trims the wick.');
        await page.keyboard.press('Escape');
        await expect.poll(() => page.evaluate(async (avatar) => {
            const { getRequestHeaders } = await import('/scripts/request-headers.js');
            const response = await fetch('/api/characters/get', { method: 'POST', headers: getRequestHeaders(), body: JSON.stringify({ avatar_url: avatar }) });
            return (await response.json()).data?.character_book?.entries?.[0]?.content;
        }, avatar)).toBe('The keeper is Ida. She trims the wick.');
    });
});
