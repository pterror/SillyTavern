import { expect } from '@playwright/test';
import { openInfoTab } from './frontent-test-utils.js';

/** @param {import('@playwright/test').Page} page */
export const greetingsList = page => page.locator('dialog.swipes');

/**
 * @param {import('@playwright/test').Page} page
 * @param {number|string} which
 */
export function greetingRow(page, which) {
    const rows = greetingsList(page).locator('li.swipe');
    if (typeof which === 'number') return rows.nth(which);
    const exactly = new RegExp(`^\\s*${which.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*$`);
    return rows.filter({ has: page.locator('.swipe-text', { hasText: exactly }) });
}

/**
 * @param {import('@playwright/test').Page} page
 * @param {number} count
 */
export async function openGreetingsList(page, count) {
    await openInfoTab(page, 'greeting');
    await page.locator('.open_alternate_greetings').click();
    await expect(greetingsList(page).locator('li.swipe')).toHaveCount(count, { timeout: 10000 });
}

/**
 * @param {import('@playwright/test').Response} response
 */
export async function bodyOf(response) {
    return JSON.parse((await response.text()).split('\n')[0]);
}

/**
 * @param {import('@playwright/test').Page} page
 */
export function waitForGreetingResponse(page) {
    return page.waitForResponse(r => new URL(r.url()).pathname === '/api/ui/action'
        && r.request().postDataJSON()?.type === 'swipes.greeting', { timeout: 15000 });
}

/**
 * @param {import('@playwright/test').Page} page
 * @param {() => Promise<void>} act
 * @param {{ rejected?: boolean }} [options]
 */
async function operate(page, act, { rejected = false } = {}) {
    const greetingResponse = waitForGreetingResponse(page);
    await act();
    expect((await bodyOf(await greetingResponse)).ok).toBe(!rejected);
}

/**
 * @param {import('@playwright/test').Page} page
 * @param {number|string} index
 * @param {string} text
 * @param {{ rejected?: boolean }} [options]
 */
export async function listEdit(page, index, text, options) {
    const row = greetingRow(page, index);
    await row.locator('.swipe-edit').click();
    await row.locator('.swipe-editor .cm-content').fill(text);
    await operate(page, () => row.getByRole('button', { name: 'Save' }).click(), options);
}

/**
 * @param {import('@playwright/test').Page} page
 * @param {string} text
 */
export async function listAdd(page, text) {
    const box = greetingsList(page).locator('.swipes-add');
    await box.locator('textarea').fill(text);
    await operate(page, () => box.getByRole('button', { name: 'Add' }).click());
}

/**
 * @param {import('@playwright/test').Page} page
 * @param {number|string} index
 * @param {{ rejected?: boolean }} [options]
 */
export async function listDelete(page, index, options) {
    await greetingRow(page, index).locator('.swipe-delete-greeting').click();
    await operate(page, () => page.locator('dialog.popup:not(.swipes) .popup-button-ok').click(), options);
}

/**
 * @param {import('@playwright/test').Page} page
 * @param {number|string} index
 */
export async function listMoveToEnd(page, index) {
    await operate(page, () => greetingRow(page, index).locator('.swipe-drag').press('End'));
}

/**
 * @param {import('@playwright/test').Page} page
 * @param {number|string} index
 * @param {{ rejected?: boolean }} [options]
 */
export async function listToggleDefault(page, index, options) {
    await operate(page, () => greetingRow(page, index).locator('.swipe-default').click(), options);
}
