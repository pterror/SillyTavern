import { test, expect } from './fixtures.js';
import { charactersPage, createCharacters, deleteCharacters, openCharactersPage, testSetup } from './frontent-test-utils.js';

if (process.env.PLAYWRIGHT_CHROME_PATH) {
    test.use({ launchOptions: { executablePath: process.env.PLAYWRIGHT_CHROME_PATH } });
}

test('characters page search: shows and drops a match made and deleted elsewhere', async ({ page }) => {
    await testSetup.awaitST({ page });
    await openCharactersPage(page);
    const name = 'Livesearchee';
    const search = charactersPage(page).locator('[id$="-character_search_bar"]');
    if (!(await search.isVisible())) await charactersPage(page).locator('[data-action="search"]').click();
    await search.fill(name);
    const row = page.locator('.characters-page-rows').getByRole('listitem', { name, exact: true });
    await expect(row).toHaveCount(0);

    const made = await createCharacters(page, [name]);
    await expect(row).toHaveCount(1, { timeout: 15000 });
    await deleteCharacters(page, made);
    await expect(row).toHaveCount(0, { timeout: 15000 });
    await expect(search).toHaveValue(name);
});
