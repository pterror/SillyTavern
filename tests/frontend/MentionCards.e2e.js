import { test, expect } from './fixtures.js';
import { testSetup, openInfoTab, chatBox } from './frontent-test-utils.js';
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
 * Hovers `pill` and returns its tooltip card's .macro-person-about text.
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

test('{{char}} card: shows creator_notes, or description when creator_notes is empty', async ({ page }) => {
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

test('{{group}} card: shows a .macro-person-card per member in a 2-column grid', async ({ page }) => {
    const ann = await createCharacter(page, 'Ann', { first_mes: 'We are {{group}}.', creator_notes: 'Notes about {{char}}.' });
    const bo = await createCharacter(page, 'Bo', { first_mes: 'We are {{group}}.', description: 'Bo is short, says {{char}}.' });
    const tiles = page.locator('.macro-tooltip:popover-open .macro-people .macro-person-card');
    const shown = async () => tiles.evaluateAll(cards => cards.map(card => [
        card.querySelector('.macro-person-name')?.textContent ?? '',
        card.querySelector('.macro-person-about')?.textContent?.trim() ?? '',
    ]));
    const pill = page.locator('#chat .mes[mesid="0"] .mes_text [data-macro-name="group"]');

    await openCharacter(page, bo);
    await page.mouse.move(0, 0);
    await pill.hover();
    await expect.poll(shown).toEqual([['Bo', 'Bo is short, says Bo.']]);

    await page.evaluate(async (members) => {
        // @ts-ignore
        const context = stTest.context();
        await context.getCharacters();
        const response = await fetch('/api/groups/create', { method: 'POST', headers: context.getRequestHeaders(), body: JSON.stringify({ name: 'Pair', members }) });
        const { openGroupById } = await import('/scripts/group-chats.js');
        await openGroupById(String((await response.json()).id));
    }, [ann, bo]);
    await expect(pill).toHaveText('Ann, Bo');
    await page.mouse.move(0, 0);
    await pill.hover();
    await expect.poll(shown).toEqual([['Ann', 'Notes about Ann.'], ['Bo', 'Bo is short, says Bo.']]);
    const grid = await page.locator('.macro-tooltip:popover-open .macro-people').evaluate(element => {
        const style = getComputedStyle(element);
        return { columns: style.gridTemplateColumns.split(' ').length, scrolls: style.overflowY };
    });
    expect(grid).toEqual({ columns: 2, scrolls: 'auto' });
    const opened = await page.evaluate(() => performance.now());
    await page.locator('.macro-tooltip:popover-open .macro-people').hover();
    await page.waitForFunction(since => performance.now() > since + 600, opened);
    await expect(tiles).toHaveCount(2);
});

test('{{char}} in user text in a group chat: shows every member\'s card', async ({ page }) => {
    const ann = await createCharacter(page, 'Ann', { first_mes: 'I am {{char}}.', creator_notes: 'Notes about {{char}}.' });
    const bo = await createCharacter(page, 'Bo', { first_mes: 'I am {{char}}.', description: 'Bo is short, says {{char}}.' });
    await page.evaluate(async (members) => {
        // @ts-ignore
        const context = stTest.context();
        await context.getCharacters();
        const response = await fetch('/api/groups/create', { method: 'POST', headers: context.getRequestHeaders(), body: JSON.stringify({ name: 'Pair', members }) });
        const { openGroupById } = await import('/scripts/group-chats.js');
        await openGroupById(String((await response.json()).id));
    }, [ann, bo]);
    const greeting = page.locator('#chat .mes[mesid="0"] .mes_text');
    await expect(greeting).toContainText('I am');
    const tiles = page.locator('.macro-tooltip:popover-open .macro-people .macro-person-card');
    const shown = async () => tiles.evaluateAll(cards => cards.map(card => [
        card.querySelector('.macro-person-name')?.textContent ?? '',
        card.querySelector('.macro-person-about')?.textContent?.trim() ?? '',
    ]));
    const members = [['Ann', 'Notes about Ann.'], ['Bo', 'Bo is short, says Bo.']];
    /** @param {import('@playwright/test').Locator} pill */
    const hoverShown = async (pill) => {
        await page.mouse.move(0, 0);
        await pill.hover();
        return shown();
    };

    const speaker = await greeting.locator('[data-macro-name="char"]').innerText();
    await expect.poll(() => cardAbout(page, greeting.locator('[data-macro-name="char"]'))).toBe(speaker === 'Ann' ? 'Notes about Ann.' : 'Bo is short, says Bo.');

    await chatBox(page).click();
    await page.keyboard.type('Hello {{char}} ');
    const boxPill = page.locator('#chat_box [data-macro-name="char"]');
    await expect(boxPill).toHaveText('Pair');
    await expect.poll(() => hoverShown(boxPill)).toEqual(members);

    await page.evaluate(async () => {
        // @ts-ignore
        await stTest.context().sendMessageAsUser('Stored, {{char}}.');
    });
    const stored = page.locator('#chat .mes[mesid="1"] .mes_text [data-macro-name="char"]');
    await expect(stored).toHaveText('Pair');
    await expect.poll(() => hoverShown(stored)).toEqual(members);
});
