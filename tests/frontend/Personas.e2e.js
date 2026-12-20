import { test, expect } from './fixtures.js';
import { createPersona, personasPage, testSetup } from './frontent-test-utils.js';

const SERAPHINA = 'default_Seraphina.png';

/** @param {import('@playwright/test').Page} page */
const tabs = page => page.locator('#tab_strip .layout-group > .tab-strip > [role=tab]');

/** @param {import('@playwright/test').Page} page */
const dialog = page => page.locator('dialog.popup[open]');

/** @param {import('@playwright/test').Page} page */
async function openSeraphina(page) {
    await page.evaluate(async (avatar) => {
        // @ts-ignore
        await stTest.context().openCharacterChat(avatar);
    }, SERAPHINA);
    await expect(page.locator('#chat .mes').first()).toBeVisible();
}

/** @param {import('@playwright/test').Page} page */
async function openPersonas(page) {
    await page.locator('#rail [data-command="page.open.personas"]').click();
    await expect(personasPage(page)).toBeVisible();
}

/**
 * @param {import('@playwright/test').Page} page
 * @param {string} avatar
 */
const row = (page, avatar) => personasPage(page).locator(`.persona-row[data-avatar="${avatar}"]`);

/** @param {import('@playwright/test').Page} page */
const editor = page => personasPage(page).locator('.persona-editor');

/**
 * Opens the persona row, then clicks .persona-use, which sets it at the top level of the range.
 * @param {import('@playwright/test').Page} page
 * @param {string} avatar
 */
async function use(page, avatar) {
    await row(page, avatar).click();
    await expect(editor(page)).toHaveAttribute('data-avatar', avatar);
    await editor(page).locator('.persona-use').click();
    await expect(row(page, avatar)).toHaveClass(/persona-in-use/);
}

/**
 * name1: the user name the chat tab sends as.
 * @param {import('@playwright/test').Page} page
 */
const sentAs = page => page.evaluate(async () => (await import('/scripts/app-selection-state.js')).name1);

/**
 * Moves .settings_level_to to `level`, which must be one of the slider's .settings_level_label.
 * @param {import('@playwright/test').Page} page
 * @param {string} level
 */
async function topHandleAt(page, level) {
    const levels = await personasPage(page).locator('.settings_level_label').evaluateAll(labels => labels.map(label => label.getAttribute('data-level')));
    const position = levels.indexOf(level);
    expect(position, `${level} among ${levels}`).not.toBe(-1);
    await personasPage(page).locator('.settings_level_to').evaluate((input, value) => {
        /** @type {HTMLInputElement} */ (input).value = String(value);
        input.dispatchEvent(new Event('change', { bubbles: true }));
    }, position);
    await expect(personasPage(page).locator(`.settings_level_label[data-level="${level}"]`)).toHaveClass(/settings_level_in_range/);
}

test.describe('personas page', () => {
    test.beforeEach(testSetup.awaitST);

    test('row click opens a persona without using it; .persona-use sets name1', async ({ page }) => {
        await openSeraphina(page);
        const ann = await createPersona(page, 'Ann');
        await openPersonas(page);
        await expect(tabs(page).last()).toHaveText('Personas');
        await expect(personasPage(page).locator('.settings_chat_target select option:checked')).toContainText('Seraphina');
        await row(page, ann).click();
        await expect(row(page, ann)).toHaveClass(/persona-open/);
        await expect(row(page, ann)).not.toHaveClass(/persona-in-use/);
        await expect(editor(page).locator('.persona-name')).toHaveText('Ann');
        await editor(page).locator('.persona-use').click();
        await expect(row(page, ann)).toHaveClass(/persona-in-use/);
        await expect.poll(() => sentAs(page)).toBe('Ann');
    });

    test('.persona-use sets the persona at the top level; .personas-unset reverts to the level below', async ({ page }) => {
        await openSeraphina(page);
        const bo = await createPersona(page, 'Bo');
        const cy = await createPersona(page, 'Cy');
        await openPersonas(page);
        await use(page, bo);

        await topHandleAt(page, 'chat');
        await use(page, cy);
        await expect(personasPage(page).locator('.personas-in-use-level .settings_level_name[data-level="chat"]')).toHaveText('Chat');
        await expect.poll(() => sentAs(page)).toBe('Cy');

        await personasPage(page).locator('.personas-unset').click();
        await expect(row(page, bo)).toHaveClass(/persona-in-use/);
        await expect.poll(() => sentAs(page)).toBe('Bo');
    });

    test('keeps an edited description and the open page across reload', async ({ page }) => {
        const di = await createPersona(page, 'Di');
        await openPersonas(page);
        await use(page, di);
        const box = editor(page).locator('.persona-description-box');
        await box.locator('.fa-pencil').click();
        await page.keyboard.insertText('Di is {{user}}.');
        await box.locator('.fa-check').click();
        await expect(row(page, di).locator('.persona-description')).toHaveText('Di is Di.');

        await page.reload();
        await testSetup.awaitST({ page });
        await expect(personasPage(page)).toBeVisible();
        await expect(editor(page).locator('.persona-description-box .text_box_view')).toContainText('Di is');
    });

    test('renames, duplicates and deletes a persona', async ({ page }) => {
        const ed = await createPersona(page, 'Ed');
        await openPersonas(page);
        await row(page, ed).click();
        await expect(editor(page)).toHaveAttribute('data-avatar', ed);
        await editor(page).locator('button[title="Rename the persona"]').click();
        await dialog(page).locator('.popup-input').fill('Edda');
        await dialog(page).locator('.popup-button-ok').click();
        await expect(row(page, ed).locator('.persona-name')).toHaveText('Edda');

        await editor(page).locator('button[title="Duplicate the persona"]').click();
        await dialog(page).locator('.popup-button-ok').click();
        await expect(personasPage(page).locator('.persona-row', { hasText: 'Edda' })).toHaveCount(2);
        // Duplicate opens the copy.
        await expect(editor(page)).not.toHaveAttribute('data-avatar', ed);
        await expect(editor(page).locator('.persona-name')).toHaveText('Edda');

        await row(page, ed).click();
        await expect(editor(page)).toHaveAttribute('data-avatar', ed);
        await editor(page).locator('button[title="Delete the persona"]').click();
        await dialog(page).locator('.popup-button-ok').click();
        await expect(row(page, ed)).toHaveCount(0);
        await expect(personasPage(page).locator('.persona-row', { hasText: 'Edda' })).toHaveCount(1);
    });
});
