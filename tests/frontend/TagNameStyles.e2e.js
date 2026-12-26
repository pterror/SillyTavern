import { chooseTag, openTagManager, searchTags, tagRow } from './tag-manager-utils.js';
import { test, expect } from './fixtures.js';
import { createCharacters, createTag, setList, testSetup, windowTabs } from './frontent-test-utils.js';

/**
 * @param {import('@playwright/test').Page} page
 * @param {string} thing
 * @param {{ property: string, value: string }[]} set
 */
const setRest = (page, thing, set) => page.evaluate(async ({ thing, set }) => {
    const { newUi } = await import('/scripts/new-ui-page.js');
    return newUi().nameStyles.setDeclarations({ thing }, 'rest', set, []);
}, { thing, set });

/**
 * @param {import('@playwright/test').Locator} locator
 * @param {string} property
 */
const styleOf = (locator, property) => locator.evaluate((element, property) => getComputedStyle(element).getPropertyValue(property), property);

test('nameStyles: styles a tag chip and its tag manager row, opens Look from the tag\'s Name look', async ({ page }) => {
    test.setTimeout(180_000);
    await testSetup.awaitST({ page });
    const name = 'Tagged';
    const [character] = await createCharacters(page, [name]);
    const tagId = await createTag(page, 'Rogue', { on: [character] });
    await setList(page, { search: name });
    const chip = page.locator(`.characters-page-rows .character_select[data-avatar="${character}"] .tags .tag`, { hasText: 'Rogue' });
    await expect(chip).toHaveText('Rogue');
    const thing = String(await chip.getAttribute('data-thing'));
    expect(thing).toMatch(/^\d+$/);
    await expect(chip).toHaveClass(new RegExp(`(^| )named named-name name-style-${thing}( |$)`));
    await expect(chip.locator('.named')).toHaveCount(0);
    expect(await setRest(page, thing, [{ property: 'color', value: 'rgb(1, 2, 3)' }, { property: 'background-color', value: 'rgb(10, 20, 30)' }])).toBeNull();
    await expect.poll(() => styleOf(chip, 'color')).toBe('rgb(1, 2, 3)');
    await expect.poll(() => styleOf(chip, 'background-color')).toBe('rgb(10, 20, 30)');

    await openTagManager(page);
    await searchTags(page, 'Rogue');
    const row = tagRow(page, tagId);
    const rowName = row.locator('[data-thing]');
    await expect(rowName).toHaveClass(new RegExp(`(^| )name-style-${thing}( |$)`));
    await expect.poll(() => styleOf(rowName, 'background-color')).toBe('rgb(10, 20, 30)');
    await expect(row.locator('toolcool-color-picker')).toHaveCount(0);
    await chooseTag(page, tagId);
    await page.getByRole('tabpanel', { name: 'Tags' }).getByRole('button', { name: 'Name Look', exact: true }).click();
    await expect(row).toBeHidden();
    const lookTabs = windowTabs(page).filter({ hasText: /^Name Look/ });
    await expect(lookTabs).toHaveCount(1);
    await expect(lookTabs).toHaveAttribute('aria-selected', 'true');
    await expect(lookTabs).toHaveAccessibleName('Name Look · Rogue');
    const screen = page.locator('.page-tab[data-page="nameStyles"]');
    await expect(screen.getByRole('heading', { name: 'Rogue', exact: true })).toBeVisible();
    const states = screen.getByRole('combobox', { name: 'State', exact: true });
    await states.click();
    await screen.getByRole('option', { name: 'Selected', exact: true }).click();
    await expect(states).toContainText('Selected');
    await states.click();
    await screen.getByRole('option', { name: 'Normal', exact: true }).click();
    await expect(states).toContainText('Normal');
    await screen.getByRole('toolbar', { name: 'Name look: Normal' }).getByRole('button', { name: 'Outline', exact: true }).click();
    await screen.getByRole('switch', { name: 'Outline', exact: true }).click();
    await expect.poll(() => styleOf(chip, '-webkit-text-stroke-width')).toBe('1px');

    await createTag(page, 'Bard', { on: [character] });
    const bard = await page.locator('.characters-page-rows .tags .tag', { hasText: 'Bard' }).getAttribute('data-thing');
    expect(await page.evaluate(async (thing) => {
        const { newUi } = await import('/scripts/new-ui-page.js');
        return newUi().nameStyles.open(thing);
    }, bard)).toBeNull();
    await expect(screen.getByRole('heading', { name: 'Bard', exact: true })).toBeVisible();
    await expect(lookTabs).toHaveCount(1);
    await expect(lookTabs).toHaveAccessibleName('Name Look · Bard');

    expect(await setRest(page, thing, [{ property: 'color', value: 'rgb(4, 5, 6)' }])).toBeNull();
    await expect.poll(() => styleOf(chip, 'color')).toBe('rgb(4, 5, 6)');
});
