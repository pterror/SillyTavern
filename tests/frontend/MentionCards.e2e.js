import { test, expect } from './fixtures.js';
import { chatBox, goToLine, messagesIn, testSetup } from './frontent-test-utils.js';

/** @typedef {import('@playwright/test').Page} Page */

test.beforeEach(testSetup.awaitST);

/**
 * @param {Page} page
 * @param {string} name
 * @param {Record<string, string>} fields
 * @returns {Promise<string>} its id
 */
function createCharacter(page, name, fields) {
    return page.evaluate(async ({ name, fields }) => {
        const headers = window['stTest'].context().getRequestHeaders({ omitContentType: true });
        const form = new FormData();
        form.set('ch_name', name);
        for (const [key, value] of Object.entries(fields)) form.set(key, value);
        const response = await fetch('/api/characters/create', { method: 'POST', headers, body: form });
        if (!response.ok) throw new Error(`create failed: ${response.status}`);
        return (await response.json()).character;
    }, { name, fields });
}

/**
 * @param {Page} page
 * @param {import('@playwright/test').Locator} name pointed at
 * @param {unknown[][]} people on the card shown then: name, about, whether the picture has loaded
 */
async function expectCards(page, name, people) {
    const card = page.locator('.macro-tooltip:popover-open .macro-person-card');
    await page.mouse.move(0, 0);
    await expect(card).toHaveCount(0);
    await name.hover();
    await expect.poll(() => card.evaluateAll(all => all.map(card => [
        card.querySelector('.macro-person-name')?.textContent ?? '',
        card.querySelector('.macro-person-about')?.textContent?.trim() ?? '',
        (/** @type {HTMLImageElement | null} */ (card.querySelector('img')))?.naturalWidth !== 0,
    ]))).toEqual(people);
}

const ANN = ['Ann', 'Notes about Ann.', true];
const BO = ['Bo', 'Bo is short, says Bo.', true];

/** @param {Page} page @param {string} greeting Ann's */
async function annAndBo(page, greeting) {
    return [
        await createCharacter(page, 'Ann', { first_mes: greeting, description: 'Ann is tall.', creator_notes: 'Notes about {{char}}.' }),
        await createCharacter(page, 'Bo', { first_mes: 'Bo here.', description: 'Bo is short, says {{char}}.' }),
    ];
}

test('names in messages and in the text box show who they are', async ({ page }) => {
    const [ann, bo] = await annAndBo(page, 'I am {{char}}.');
    const nameIn = (/** @type {number} */ at) => messagesIn(page).nth(at).locator('.mes_text [data-macro-name="char"]');
    await goToLine(page, [ann], [{ text: 'Oh, {{char}}.' }]);
    await expectCards(page, nameIn(0), [ANN]);
    await expectCards(page, nameIn(1), [ANN]);
    await chatBox(page).click();
    await page.keyboard.type('Hello {{char}} ');
    await expectCards(page, chatBox(page).locator('[data-macro-name="char"]'), [ANN]);

    await goToLine(page, [ann, bo], [{ text: 'Oh, {{char}}.' }]);
    await expectCards(page, nameIn(0), [ANN]);
    await expectCards(page, nameIn(1), [ANN, BO]);
});

test('{{group}} shows everyone there, two beside each other', async ({ page }) => {
    const people = await annAndBo(page, 'We are {{group}}.');
    await goToLine(page, people, [{ text: 'Hello.' }]);
    const name = messagesIn(page).first().locator('.mes_text [data-macro-name="group"]');
    await expect(name).toHaveText('Ann, Bo');
    await expectCards(page, name, [ANN, BO]);
    const columns = await page.locator('.macro-tooltip:popover-open .macro-people').evaluate(element => getComputedStyle(element).gridTemplateColumns.split(' ').length);
    expect(columns).toBe(2);
});
