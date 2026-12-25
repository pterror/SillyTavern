import { test, expect } from './fixtures.js';
import { createPersona, editPersona, inPersonasPage, personaRows, testSetup } from './frontent-test-utils.js';

test.describe('cross-tab sync', () => {
    test.beforeEach(testSetup.awaitST);

    test('syncs an edited persona description to another tab', async ({ page }) => {
        const avatar = await createPersona(page, 'Recorded');
        const other = await page.context().newPage();
        await testSetup.awaitST({ page: other });
        await inPersonasPage(page, async (personas) => {
            await editPersona(personas, avatar, 'Recorded');
            const description = personas.getByRole('textbox', { name: 'Description', exact: true });
            await description.click();
            await page.keyboard.insertText('Written in the first tab');
            await description.press('Tab');
            await expect.poll(async () => (await personaRows(page, [avatar]))[0]?.description).toBe('Written in the first tab');
        });

        await expect.poll(async () => (await personaRows(other, [avatar]))[0]?.description, { timeout: 10000 }).toBe('Written in the first tab');
        await other.close();
    });
});
