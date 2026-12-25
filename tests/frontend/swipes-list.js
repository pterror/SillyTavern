import { actionAnswered } from './connection.js';
import { expect } from '@playwright/test';

/** @param {import('@playwright/test').Page} page */
export const greetingsList = page => page.locator('[data-kit=dialog]').filter({ has: page.getByRole('feed') });

/**
 * The list's articles, each a swipe or greeting.
 * @param {import('@playwright/test').Page} page
 */
export const swipeRows = page => greetingsList(page).getByRole('article');

/**
 * An article by position, or by its whole text.
 * @param {import('@playwright/test').Page} page
 * @param {number|string} which
 */
export function greetingRow(page, which) {
    const rows = swipeRows(page);
    if (typeof which === 'number') return rows.nth(which);
    const exactly = new RegExp(`^\\s*${which.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*$`);
    return rows.filter({ has: page.locator('[data-kit=user-text]', { hasText: exactly }) });
}

/**
 * The article whose text is `text` now, kept as it is edited.
 * @param {import('@playwright/test').Page} page
 * @param {string} text
 */
export async function rowWithText(page, text) {
    const row = greetingRow(page, text);
    await expect(row).toHaveCount(1, { timeout: 10000 });
    const id = await row.getAttribute('id');
    return greetingsList(page).locator(`[id="${id}"]`);
}

/**
 * The warning an article or the list shows about held text.
 * @param {import('@playwright/test').Locator} at
 */
export const heldWarning = at => at.locator('[data-kit=status]').filter({ hasText: 'Not saved' });

/**
 * The text an article shows, while it isn't edited.
 * @param {import('@playwright/test').Locator} row
 */
export const rowText = row => row.locator('[data-kit=user-text]');

/**
 * The editor of an article's text, while it is edited.
 * @param {import('@playwright/test').Locator} row
 */
export const rowEditor = row => row.locator('[data-kit=user-text-editor] .cm-content');

/**
 * Chooses `name` in an article's actions menu.
 * @param {import('@playwright/test').Locator} row
 * @param {string | RegExp} name
 */
export async function rowAction(row, name) {
    await row.getByRole('button', { name: 'Actions' }).click();
    await row.page().getByRole('menuitem', { name, exact: typeof name === 'string' }).click();
}

/**
 * Opens the list of a character's greetings.
 * @param {import('@playwright/test').Page} page
 * @param {string} character id
 * @param {number} count
 */
export async function openGreetingsList(page, character, count) {
    await page.evaluate(async character => (await import('/scripts/new-ui-page.js')).newUi().swipes.openGreetings(character, ''), character);
    await expect(swipeRows(page)).toHaveCount(count, { timeout: 10000 });
}

/**
 * Opens the list of a message's versions.
 * @param {import('@playwright/test').Locator} message its article
 */
export async function openVersions(message) {
    // A message shows its buttons once pointed at.
    await message.hover();
    await message.getByRole('button', { name: 'More', exact: true }).click();
    await message.page().getByRole('menuitem', { name: 'All versions', exact: true }).click();
    await expect(greetingsList(message.page())).toBeVisible();
}

/**
 * @param {import('@playwright/test').Page} page
 * @param {() => Promise<void>} act
 * @param {{ rejected?: boolean }} [options]
 */
async function operate(page, act, { rejected = false } = {}) {
    const greetingResponse = actionAnswered(page, 'swipes.greeting');
    await act();
    expect((await greetingResponse).ok).toBe(!rejected);
}

/**
 * Edits a greeting's text to `text`, which is saved as it is typed, and waits for the write of the whole of it.
 * @param {import('@playwright/test').Page} page
 * @param {number|string} index
 * @param {string} text
 * @returns {Promise<any>} The write's outcome
 */
export async function listEdit(page, index, text) {
    const row = typeof index === 'number' ? greetingRow(page, index) : await rowWithText(page, index);
    await rowAction(row, 'Edit');
    const written = actionAnswered(page, 'swipes.write', payload => payload.text === text);
    await rowEditor(row).fill(text);
    const body = await written;
    expect(body.ok).toBe(true);
    return body.outcome;
}

/**
 * Drafts a new greeting with `text`, which is added on its first write.
 * @param {import('@playwright/test').Page} page
 * @param {string} text
 * @returns {Promise<any>} The add's outcome
 */
export async function listAdd(page, text) {
    await greetingsList(page).getByRole('button', { name: 'New greeting' }).click();
    const added = actionAnswered(page, 'swipes.add');
    await greetingsList(page).locator('[data-kit=user-text-editor] .cm-content').last().fill(text);
    const body = await added;
    expect(body.ok).toBe(true);
    return body.outcome;
}

/**
 * @param {import('@playwright/test').Page} page
 * @param {number|string} index
 * @param {{ rejected?: boolean }} [options]
 */
export async function listDelete(page, index, options) {
    const row = typeof index === 'number' ? greetingRow(page, index) : await rowWithText(page, index);
    await rowAction(row, 'Delete from card');
    await operate(page, () => row.locator('[data-kit=status]').filter({ hasText: 'Delete this greeting from the card?' }).getByRole('button', { name: 'Delete' }).click(), options);
}

/**
 * @param {import('@playwright/test').Page} page
 * @param {number|string} index
 */
export async function listMoveToEnd(page, index) {
    await operate(page, () => rowAction(greetingRow(page, index), 'Move to the bottom'));
}

/**
 * @param {import('@playwright/test').Page} page
 * @param {number|string} index
 * @param {{ rejected?: boolean }} [options]
 */
export async function listToggleDefault(page, index, options) {
    await operate(page, () => rowAction(greetingRow(page, index), /^(Default greeting|Not the default greeting)$/), options);
}
