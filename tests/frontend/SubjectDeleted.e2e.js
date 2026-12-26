import { test, expect } from './fixtures.js';
import { createCharacters, deleteCharacters, testSetup, windowTabs } from './frontent-test-utils.js';
import { deleteWorld, makeWorld, openWorld } from './worlds.js';

/**
 * @param {import('@playwright/test').Page} page
 * @param {string} label tab title prefix
 */
const pageTabs = (page, label) => windowTabs(page).filter({ hasText: new RegExp(`^${label}`) });

/** @param {import('@playwright/test').Page} page */
const homeTab = page => windowTabs(page).first();

/**
 * @param {import('@playwright/test').Page} page
 * @param {string} character id
 * @param {string} name
 */
async function openLook(page, character, name) {
    await page.evaluate(async character => (await import('/scripts/new-ui-page.js')).newUi().nameStyles.open(character), character);
    await expect(pageTabs(page, 'Name Look')).toHaveAccessibleName(`Name Look · ${name}`);
}

test.describe('#tab_strip page tab of a deleted subject', () => {
    test.beforeEach(testSetup.awaitST);

    test('deleting a character closes its Look tab in every window, selected or not', async ({ page }) => {
        const name = 'Fleeting';
        const [character] = await createCharacters(page, [name]);
        await openLook(page, character, name);

        const other = await page.context().newPage();
        await testSetup.awaitST({ page: other });
        await openLook(other, character, name);
        await homeTab(other).click();
        await expect(homeTab(other)).toHaveAttribute('aria-selected', 'true');

        await deleteCharacters(page, [character]);
        await expect(pageTabs(page, 'Name Look')).toHaveCount(0);
        await expect(pageTabs(other, 'Name Look')).toHaveCount(0);
        await other.close();
    });

    test('deleteWorld closes the Worlds tab in every window, selected or not', async ({ page }) => {
        const name = 'Ephemera';
        await makeWorld(page, name);
        await expect(pageTabs(page, 'Worlds')).toHaveAccessibleName(`Worlds · ${name}`);

        const other = await page.context().newPage();
        await testSetup.awaitST({ page: other });
        await openWorld(other, name);
        await homeTab(other).click();
        await expect(homeTab(other)).toHaveAttribute('aria-selected', 'true');
        await expect(pageTabs(other, 'Worlds')).toHaveAccessibleName(`Worlds · ${name}`);

        await deleteWorld(page, name);
        await expect(pageTabs(page, 'Worlds')).toHaveCount(0);
        await expect(pageTabs(other, 'Worlds')).toHaveCount(0);
        await other.close();
    });
});
