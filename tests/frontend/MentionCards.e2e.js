import { test, expect } from './fixtures.js';
import { testSetup, openInfoTab } from './frontent-test-utils.js';
import { openCharacter } from './llamacpp-mock.js';

if (process.env.PLAYWRIGHT_CHROME_PATH) {
    test.use({ launchOptions: { executablePath: process.env.PLAYWRIGHT_CHROME_PATH } });
}

test.beforeEach(testSetup.awaitST);

/**
 * @param {import('@playwright/test').Page} page
 * @param {string} name
 * @param {Record<string, string>} fields
 * @returns {Promise<string>}
 */
function createCharacter(page, name, fields) {
    return page.evaluate(async ({ name, fields }) => {
        // @ts-ignore
        const headers = stTest.context().getRequestHeaders({ omitContentType: true });
        const form = new FormData();
        form.set('ch_name', name);
        for (const [key, value] of Object.entries(fields)) form.set(key, value);
        const response = await fetch('/api/characters/create', { method: 'POST', headers, body: form });
        if (!response.ok) throw new Error(`create failed: ${response.status}`);
        return (await response.text()).trim();
    }, { name, fields });
}

/**
 * What a mention's card says when its pill is hovered
 * @param {import('@playwright/test').Page} page
 * @param {import('@playwright/test').Locator} pill
 */
async function cardAbout(page, pill) {
    await page.mouse.move(0, 0);
    await pill.hover();
    const about = page.locator('.macro-tooltip:popover-open .macro-person-about');
    await expect(about).toHaveCount(1);
    return (await about.innerText()).trim();
}

const GREETING = 'I am {{char}}, hello {{user}}.';

test('shows a character\'s creator notes on its mention\'s card, or its description when it has none', async ({ page }) => {
    const ann = await createCharacter(page, 'Ann', { first_mes: GREETING, description: 'Ann is tall. ' + GREETING, creator_notes: 'Notes about {{char}}.' });
    const bo = await createCharacter(page, 'Bo', { first_mes: GREETING, description: 'Bo is short, says {{char}}.' });

    await openCharacter(page, ann);
    const greeting = page.locator('#chat .mes[mesid="0"] .mes_text');
    await expect.poll(() => cardAbout(page, greeting.locator('[data-macro-name="char"]'))).toBe('Notes about Ann.');
    await openInfoTab(page, 'description');
    await expect.poll(() => cardAbout(page, page.locator('.field_preview[data-for="description_textarea"] [data-macro-name="char"]'))).toBe('Notes about Ann.');

    await openCharacter(page, bo);
    await expect.poll(() => cardAbout(page, greeting.locator('[data-macro-name="char"]'))).toBe('Bo is short, says Bo.');

    await page.evaluate(async (members) => {
        // @ts-ignore
        const context = stTest.context();
        await context.getCharacters();
        const response = await fetch('/api/groups/create', { method: 'POST', headers: context.getRequestHeaders(), body: JSON.stringify({ name: 'Pair', members }) });
        const { openGroupById } = await import('/scripts/group-chats.js');
        await openGroupById(String((await response.json()).id));
    }, [ann, bo]);
    await expect(greeting).toContainText('hello');
    const speaker = await greeting.locator('[data-macro-name="char"]').innerText();
    await expect.poll(() => cardAbout(page, greeting.locator('[data-macro-name="char"]'))).toBe(speaker === 'Ann' ? 'Notes about Ann.' : 'Bo is short, says Bo.');
});
