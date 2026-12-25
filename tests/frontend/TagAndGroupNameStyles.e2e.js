import { chooseTag, openTagManager, searchTags, tagRow } from './tag-manager-utils.js';
import { test, expect } from './fixtures.js';
import { createCharacters, testSetup, openCharactersPage, windowTabs } from './frontent-test-utils.js';

/**
 * @param {import('@playwright/test').Page} page
 * @param {string} path
 * @param {object} [body]
 */
async function api(page, path, body = {}) {
    return page.evaluate(async ({ path, body }) => {
        // @ts-ignore
        const headers = stTest.context().getRequestHeaders();
        const response = await fetch(path, { method: 'POST', headers, body: JSON.stringify(body) });
        if (!response.ok) throw new Error(`${path} -> ${response.status}`);
        return response.json();
    }, { path, body });
}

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

/**
 * @param {import('@playwright/test').Page} page
 * @param {string} text
 */
async function search(page, text) {
    const field = page.locator('.characters-page [id$="-character_search_bar"]');
    if (!await field.isVisible()) await page.locator('.characters-page [data-action="search"]').click();
    await field.fill(text);
}

test('nameStyles: styles a tag chip and its tag manager row, opens Look from the tag\'s Name look', async ({ page }) => {
    test.setTimeout(180_000);
    await testSetup.awaitST({ page });
    const name = 'Tagged';
    const tagId = 'looked';
    const [character] = await createCharacters(page, [name]);
    const { tag } = await api(page, '/api/tags/create', { tag: { id: tagId, name: 'Rogue', color: 'rgb(10, 20, 30)', color2: 'rgb(1, 2, 3)' } });
    expect(tag.thing).toMatch(/^\d+$/);
    expect(tag).not.toHaveProperty('color');
    await api(page, '/api/tags/assign', { id: character, tagId });

    await openCharactersPage(page);
    await page.evaluate(async () => {
        // @ts-ignore
        await stTest.context().getCharacters();
    });
    await search(page, name);
    const chip = page.locator(`.characters-page-rows .character_select[data-avatar="${character}"] .tags .tag[id="${tagId}"]`);
    await expect(chip).toHaveText('Rogue');
    await expect(chip).toHaveClass(new RegExp(`(^| )named named-name name-style-${tag.thing}( |$)`));
    await expect(chip).toHaveAttribute('data-thing', tag.thing);
    await expect(chip.locator('.named')).toHaveCount(0);
    await expect.poll(() => styleOf(chip, 'color')).toBe('rgb(1, 2, 3)');
    await expect.poll(() => styleOf(chip, 'background-color')).toBe('rgb(10, 20, 30)');

    await openTagManager(page);
    await searchTags(page, 'Rogue');
    const row = tagRow(page, tagId);
    const rowName = row.locator('[data-thing]');
    await expect(rowName).toHaveClass(new RegExp(`(^| )name-style-${tag.thing}( |$)`));
    await expect.poll(() => styleOf(rowName, 'background-color')).toBe('rgb(10, 20, 30)');
    await expect(row.locator('toolcool-color-picker')).toHaveCount(0);
    await chooseTag(page, tagId);
    await page.getByRole('button', { name: 'Name look', exact: true }).click();
    await expect(row).toBeHidden();
    const lookTabs = windowTabs(page).filter({ hasText: /^Look/ });
    await expect(lookTabs).toHaveCount(1);
    await expect(lookTabs).toHaveAttribute('aria-selected', 'true');
    await expect(lookTabs).toHaveAccessibleName('Look · Rogue');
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

    const { tag: bard } = await api(page, '/api/tags/create', { tag: { id: 'bard', name: 'Bard' } });
    expect(await page.evaluate(async (thing) => {
        const { newUi } = await import('/scripts/new-ui-page.js');
        return newUi().nameStyles.open(thing);
    }, String(bard.thing))).toBeNull();
    await expect(screen.getByRole('heading', { name: 'Bard', exact: true })).toBeVisible();
    await expect(lookTabs).toHaveCount(1);
    await expect(lookTabs).toHaveAccessibleName('Look · Bard');

    expect(await setRest(page, String(tag.thing), [{ property: 'color', value: 'rgb(4, 5, 6)' }])).toBeNull();
    await expect.poll(() => styleOf(chip, 'color')).toBe('rgb(4, 5, 6)');
});
