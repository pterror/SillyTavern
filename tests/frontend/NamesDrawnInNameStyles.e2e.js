import { test, expect } from './fixtures.js';
import { beginWith, characterRows, createCharacters, currentTab, messagesIn, openCharactersPage, tabIdOf, testSetup, windowTab, windowTabs } from './frontent-test-utils.js';

/** @param {import('@playwright/test').Locator} locator */
const colorOf = locator => locator.evaluate(element => getComputedStyle(element).color);

test('the color set in a character\'s Look tab shows at its messages and in the list', async ({ page }) => {
    await testSetup.awaitST({ page });
    const name = 'Edited';
    const [character] = await createCharacters(page, [name], { greetings: ['Hello.'] });
    await beginWith(page, [character]);
    const nameLine = messagesIn(page).first().locator('.name_text .named, .name_text.named');
    await expect(nameLine).toHaveText(name);
    const plain = await colorOf(nameLine);
    const messages = String(await tabIdOf(currentTab(page)));

    const openLook = () => page.evaluate(async (character) => {
        const { newUi } = await import('/scripts/new-ui-page.js');
        return newUi().nameStyles.open(character);
    }, character);
    expect(await openLook()).toBeNull();
    const lookTab = windowTabs(page).filter({ hasText: /^Name Look/ });
    await expect(lookTab).toHaveAttribute('aria-selected', 'true');
    await expect(lookTab).toHaveAccessibleName(`Name Look · ${name}`);
    const screen = page.locator('.page-tab[data-page="nameStyles"]');
    await screen.getByRole('toolbar', { name: 'Name look: Normal' }).getByRole('button', { name: 'Color', exact: true }).click();
    await screen.getByRole('switch', { name: 'Color', exact: true }).click();

    await windowTab(page, messages).click();
    await expect.poll(() => colorOf(nameLine)).toBe('rgb(246, 207, 134)');
    expect(plain).not.toBe('rgb(246, 207, 134)');
    expect(await openLook()).toBeNull();
    await expect(lookTab).toHaveCount(1);

    await openCharactersPage(page);
    await expect.poll(() => colorOf(characterRows(page).locator('.ch_name .named', { hasText: name }))).toBe('rgb(246, 207, 134)');
});
