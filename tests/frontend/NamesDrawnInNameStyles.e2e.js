import { test, expect } from './fixtures.js';
import { testSetup, openCharactersPage } from './frontent-test-utils.js';

/**
 * @param {import('@playwright/test').Page} page
 * @param {string} name
 */
async function createCharacter(page, name) {
    return page.evaluate(async (name) => {
        // @ts-ignore
        const headers = stTest.context().getRequestHeaders({ omitContentType: true });
        const form = new FormData();
        form.set('ch_name', name);
        form.set('first_mes', 'Hello.');
        const response = await fetch('/api/characters/create', { method: 'POST', headers, body: form });
        if (!response.ok) throw new Error(`create failed: ${response.status}`);
        return response.text();
    }, name);
}

/**
 * @param {import('@playwright/test').Page} page
 * @param {string} thing
 * @param {{ property: string, value: string }[]} set
 * @param {string[]} reset
 */
const setRest = (page, thing, set, reset) => page.evaluate(async ({ thing, set, reset }) => {
    const { newUi } = await import('/scripts/new-ui-page.js');
    return newUi().nameStyles.setDeclarations({ thing }, 'rest', set, reset);
}, { thing, set, reset });

/** @param {import('@playwright/test').Locator} locator */
const colorOf = locator => locator.evaluate(element => getComputedStyle(element).color);

test('nameStyles.setDeclarations: applies a character color to its .mes name and list row', async ({ page }) => {
    test.setTimeout(120_000);
    await testSetup.awaitST({ page });
    const name = 'Looked';
    const avatar = await createCharacter(page, name);
    await openCharactersPage(page);
    await page.evaluate(async () => {
        // @ts-ignore
        await stTest.context().getCharacters();
    });
    const search = page.locator('.characters-page [id$="-character_search_bar"]');
    if (!await search.isVisible()) await page.locator('.characters-page [data-action="search"]').click();
    await search.fill(name);
    const row = page.locator(`.characters-page-rows .character_select[data-avatar="${avatar}"]`);
    await expect(row).toHaveClass(/name-style-scope/);
    const listed = row.locator('.ch_name .named');
    await expect(listed).toHaveText(name);
    const thing = await listed.getAttribute('data-thing');
    expect(thing).toMatch(/^\d+$/);
    await expect(listed).toHaveClass(`named named-name name-style-${thing}`);
    const plain = await colorOf(listed);

    await page.evaluate(async (avatar) => {
        const { selectCharacterByAvatar } = await import('/script.js');
        await selectCharacterByAvatar(avatar);
    }, avatar);
    await expect(page.locator('#chat .mes[mesid="0"]')).toHaveCount(1);
    await expect(page.locator('#chat .mes[mesid="0"]')).toHaveClass(/name-style-scope/);
    const nameLine = page.locator('#chat .mes[mesid="0"] .name_text .named');
    await expect(nameLine).toHaveClass(`named named-name name-style-${thing}`);
    await expect(nameLine).toHaveText(name);

    expect(await setRest(page, String(thing), [{ property: 'color', value: 'rgb(1, 2, 3)' }], [])).toBeNull();
    await expect.poll(() => colorOf(nameLine)).toBe('rgb(1, 2, 3)');
    await expect.poll(() => colorOf(listed)).toBe('rgb(1, 2, 3)');

    expect(await setRest(page, String(thing), [], ['color'])).toBeNull();
    await expect.poll(() => colorOf(listed)).toBe(plain);
    await expect.poll(() => colorOf(nameLine)).not.toBe('rgb(1, 2, 3)');
});

test('Look tab: a color edit applies to the chat name, and nameStyles.open reuses the tab', async ({ page }) => {
    test.setTimeout(120_000);
    await testSetup.awaitST({ page });
    const name = 'Edited';
    const avatar = await createCharacter(page, name);
    await openCharactersPage(page);
    await page.evaluate(async (avatar) => {
        // @ts-ignore
        await stTest.context().getCharacters();
        const { selectCharacterByAvatar } = await import('/script.js');
        await selectCharacterByAvatar(avatar);
    }, avatar);
    const nameLine = page.locator('#chat .mes[mesid="0"] .name_text .named');
    await expect(nameLine).toHaveText(name);
    const chatTab = page.locator('.tab-strip-tab.active');
    const chatTabId = await chatTab.getAttribute('data-tab');

    await page.locator('#character_name_style_inline').click();
    const lookTab = page.locator('.tab-strip-tab[title^="Look"]');
    await expect(lookTab).toHaveAttribute('aria-selected', 'true');
    await expect(lookTab).toHaveAttribute('title', `Look · ${name}`);
    const screen = page.locator('.page-tab[data-page="nameStyles"]');
    await expect(screen.getByRole('heading', { name, exact: true })).toBeVisible();
    await screen.getByRole('toolbar', { name: 'Name look: Normal' }).getByRole('button', { name: 'Color', exact: true }).click();
    await screen.getByRole('switch', { name: 'Color', exact: true }).click();
    await expect.poll(() => colorOf(nameLine)).toBe('rgb(246, 207, 134)');

    await page.locator(`.tab-strip-tab[data-tab="${chatTabId}"]`).click();
    await expect(nameLine).toBeVisible();
    const thing = await nameLine.getAttribute('data-thing');
    expect(await page.evaluate(async (thing) => {
        const { newUi } = await import('/scripts/new-ui-page.js');
        return newUi().nameStyles.open(thing);
    }, thing)).toBeNull();
    await expect(lookTab).toHaveCount(1);
    await expect(lookTab).toHaveAttribute('aria-selected', 'true');
});
