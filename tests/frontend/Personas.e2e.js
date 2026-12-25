import { test, expect } from './fixtures.js';
import { createPersona, editPersona, personaAction, personaCell, personaGrid, personasPage, testSetup, windowTabs } from './frontent-test-utils.js';

const SERAPHINA = 'default_Seraphina.png';

/** @param {import('@playwright/test').Page} page */
const tabs = windowTabs;

/**
 * @param {import('@playwright/test').Page} page
 * @param {string} name
 */
const dialog = (page, name) => page.getByRole('dialog', { name, exact: true });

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
    await expect(personaGrid(personasPage(page))).toBeVisible();
}

/**
 * @param {import('@playwright/test').Page} page
 * @param {string} avatar
 */
const cell = (page, avatar) => personaCell(personasPage(page), avatar);

/**
 * Uses the persona with a press on its cell, which states it at the top level of the range.
 * @param {import('@playwright/test').Page} page
 * @param {string} avatar
 */
async function use(page, avatar) {
    await cell(page, avatar).click();
    await expect(cell(page, avatar)).toHaveAttribute('aria-current', 'true');
}

/** @param {import('@playwright/test').Page} page */
const nameField = page => personasPage(page).getByRole('textbox', { name: 'Name', exact: true });

/**
 * name1: the user name the chat tab sends as.
 * @param {import('@playwright/test').Page} page
 */
const sentAs = page => page.evaluate(async () => (await import('/scripts/app-selection-state.js')).name1);

/**
 * Moves the page's upper level thumb to `level`, one of the stops of its level range.
 * @param {import('@playwright/test').Page} page
 * @param {string} level
 */
async function topHandleAt(page, level) {
    const range = personasPage(page).locator('[data-kit="level-range"]');
    const levels = await range.locator('[data-stop]').evaluateAll(stops => stops.map(stop => stop.getAttribute('data-stop')));
    const position = levels.indexOf(level);
    expect(position, `${level} among ${levels}`).not.toBe(-1);
    const thumb = range.getByRole('slider', { name: 'Narrowest level', exact: true });
    const now = Number(await thumb.getAttribute('aria-valuenow'));
    await thumb.focus();
    // Each step is sent on its own; the next waits until the server has taken it (the range is no longer busy).
    for (let step = now; step !== position;) {
        await thumb.press(position > step ? 'ArrowRight' : 'ArrowLeft');
        step += Math.sign(position - step);
        await expect(thumb).toHaveAttribute('aria-valuenow', String(step));
        await expect(range).not.toHaveAttribute('aria-busy', 'true');
    }
}

/**
 * Replaces the text of `field` with `typed` and commits it by moving focus on.
 * @param {import('@playwright/test').Locator} field
 * @param {string} typed
 */
async function retype(field, typed) {
    await field.click();
    await field.press('ControlOrMeta+a');
    await field.page().keyboard.insertText(typed);
    await field.press('Tab');
}

test.describe('personas page', () => {
    test.beforeEach(testSetup.awaitST);

    test('Edit opens a persona without using it; a press on its cell uses it and sets name1', async ({ page }) => {
        await openSeraphina(page);
        const ann = await createPersona(page, 'Ann');
        await openPersonas(page);
        await expect(tabs(page).last()).toHaveText('Personas');
        await expect(personasPage(page).getByRole('combobox', { name: 'For the tab', exact: true })).toHaveValue(/Seraphina/);
        await editPersona(personasPage(page), ann, 'Ann');
        await expect(cell(page, ann)).not.toHaveAttribute('aria-current', 'true');
        await use(page, ann);
        await expect(nameField(page)).toHaveValue('Ann');
        await expect.poll(() => sentAs(page)).toBe('Ann');
    });

    test('a press sets the persona at the top level; Unset persona reverts to the level below', async ({ page }) => {
        await openSeraphina(page);
        const bo = await createPersona(page, 'Bo');
        const cy = await createPersona(page, 'Cy');
        await openPersonas(page);
        await use(page, bo);

        await topHandleAt(page, 'here');
        await use(page, cy);
        await expect(personasPage(page).getByText(/is in use, stated at/)).toContainText('From here on');
        await expect.poll(() => sentAs(page)).toBe('Cy');

        await personasPage(page).getByRole('button', { name: 'Unset persona', exact: true }).click();
        await expect(cell(page, bo)).toHaveAttribute('aria-current', 'true');
        await expect.poll(() => sentAs(page)).toBe('Bo');
    });

    test('keeps an edited description and the open persona across reload', async ({ page }) => {
        const di = await createPersona(page, 'Di');
        await openPersonas(page);
        await use(page, di);
        await retype(personasPage(page).getByRole('textbox', { name: 'Description', exact: true }), 'Di is {{user}}.');

        await page.reload();
        await testSetup.awaitST({ page });
        await expect(personaGrid(personasPage(page))).toBeVisible();
        await expect(nameField(page)).toHaveValue('Di');
        await expect(personasPage(page).getByRole('textbox', { name: 'Description', exact: true })).toHaveText('Di is {{user}}.');
    });

    test('renames, duplicates and deletes a persona', async ({ page }) => {
        const ed = await createPersona(page, 'Ed');
        await openPersonas(page);
        await editPersona(personasPage(page), ed, 'Ed');
        await retype(nameField(page), 'Edda');
        await expect(cell(page, ed).locator('[data-part=title]')).toHaveText('Edda');

        const named = personaGrid(personasPage(page)).locator('[data-item]').filter({ has: page.locator('[data-part=title]', { hasText: /^Edda$/ }) });
        await personaAction(personasPage(page), ed, 'Duplicate…');
        await dialog(page, 'Duplicate persona').getByRole('button', { name: 'Duplicate', exact: true }).click();
        await expect(named).toHaveCount(2);

        await personaAction(personasPage(page), ed, 'Delete…');
        await dialog(page, 'Delete personas').getByRole('button', { name: 'Delete', exact: true }).click();
        await expect(cell(page, ed)).toHaveCount(0);
        await expect(named).toHaveCount(1);
    });

    test('deletes the picked personas together', async ({ page }) => {
        const fay = await createPersona(page, 'Fay');
        const gus = await createPersona(page, 'Gus');
        await openPersonas(page);
        await cell(page, fay).click({ modifiers: ['ControlOrMeta'] });
        await cell(page, gus).click({ modifiers: ['ControlOrMeta'] });
        await expect(personasPage(page).getByRole('status').filter({ hasText: '2 selected' })).toBeVisible();
        await personasPage(page).getByRole('button', { name: 'Delete…', exact: true }).click();
        await dialog(page, 'Delete personas').getByRole('button', { name: 'Delete', exact: true }).click();
        await expect(cell(page, fay)).toHaveCount(0);
        await expect(cell(page, gus)).toHaveCount(0);
    });
});
