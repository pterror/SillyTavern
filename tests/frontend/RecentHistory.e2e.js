import { test, expect } from './fixtures.js';
import { chatBox, goToLine, messagesIn, seraphina, testSetup, windowTabs } from './frontent-test-utils.js';

const MOD = process.platform === 'darwin' ? 'Meta' : 'Control';

/**
 * Goes to a line that ends at "other one", another version of "more", from which a line went on to "reply two".
 * @param {import('@playwright/test').Page} page
 */
async function leaveALine(page) {
    await testSetup.awaitST({ page });
    const character = await seraphina(page);
    const says = (/** @type {string} */ text) => ({ as: /** @type {const} */ ('character'), speaker: character, text });
    const ids = await goToLine(page, [character], [{ text: 'hello' }, says('reply one'), { text: 'more' }, says('reply two')]);
    await page.evaluate(async ({ character, beside, message }) => {
        const { actingSession, connected } = await import('/scripts/request-headers.js');
        const headers = window['stTest'].context().getRequestHeaders();
        const last = await (await fetch('/api/ui/states.last', { method: 'POST', headers, body: JSON.stringify({ character }) })).json();
        const added = await connected.session.act(actingSession(), 'messages.addSwipe', { history: last.value.history, beside: { message: beside }, message });
        if (!added.ok) throw new Error(added.error);
    }, { character, beside: ids[3], message: { text: 'other one' } });
    await expect(messagesIn(page).last()).toContainText('other one');
}

/** @param {import('@playwright/test').Page} page */
const tabs = windowTabs;
/** @param {import('@playwright/test').Page} page */
const historyTabs = page => tabs(page).filter({ hasText: 'Recent history' });
/** @param {import('@playwright/test').Page} page */
const history = page => page.locator('.page-tab[data-page="recentHistory"]:not([hidden])');
/** @param {import('@playwright/test').Page} page */
const rows = page => history(page).getByRole('treegrid').getByRole('row');

test.describe('recentHistory page', () => {
    test('opens from the rail and the command palette and jumps to an entry', async ({ page }) => {
        await leaveALine(page);
        const picture = await messagesIn(page).first().locator('.mesAvatarWrapper img').first().getAttribute('src');

        await page.locator('#rail').getByRole('button', { name: 'Recent history', exact: true }).click();
        await expect(history(page)).toBeVisible();
        await expect(history(page).locator('[role=tab][aria-selected=true]')).toHaveText('From here');
        await expect(rows(page)).toHaveCount(1);
        await expect(rows(page).first()).toContainText('other one');
        await expect(rows(page).first()).toContainText('Now');
        await expect(rows(page).first()).toContainText('+1 other ending');
        await expect(rows(page).nth(0).locator('[data-kit=avatar] img')).toHaveAttribute('src', String(picture));

        await tabs(page).filter({ hasText: /^Seraphina$/ }).click();
        await expect(history(page)).toHaveCount(0);
        await chatBox(page).click();
        await page.keyboard.press(`${MOD}+k`);
        const palette = page.locator('.commandPalette');
        await expect(palette).toBeVisible();
        await page.keyboard.type('recent history');
        await expect(palette.locator('[role=option]').first()).toContainText('Recent history');
        await page.keyboard.press('Enter');
        await expect(history(page)).toBeVisible();
        await expect(historyTabs(page)).toHaveCount(1);

        await history(page).getByRole('tab', { name: 'Everything' }).click();
        await expect(history(page).locator('[role=tab][aria-selected=true]')).toHaveText('Everything');
        await expect(rows(page).first()).toContainText('other one');

        await expect(rows(page).first()).toHaveAttribute('aria-expanded', 'false');
        await history(page).getByRole('treegrid').press('ArrowRight');
        await rows(page).filter({ hasText: 'reply two' }).getByRole('gridcell').first().click();
        await expect(history(page)).toHaveCount(0);
        await expect(messagesIn(page).last()).toContainText('reply two');
    });

    test('is about the messages tab used last and reuses one tab from any opener', async ({ page }) => {
        await leaveALine(page);
        await page.evaluate(async () => (await import('/scripts/new-ui-page.js')).newUi().recentHistory.open());
        await expect(historyTabs(page)).toHaveText('Recent history');
        await expect(history(page).locator('[role=tab][aria-selected=true]')).toHaveText('From here');

        await tabs(page).first().click();
        await expect(tabs(page).first()).toHaveAttribute('aria-selected', 'true');
        await page.keyboard.press(`${MOD}+k`);
        await page.keyboard.type('recent history');
        await page.keyboard.press('Enter');
        await expect(historyTabs(page)).toHaveCount(1);
        await expect(historyTabs(page)).toHaveAttribute('aria-selected', 'true');
        await expect(history(page).locator('[role=tab][aria-selected=true]')).toHaveText('From here');

        // Closing the last chat tab keeps the recentHistory tab open, without its tabs.
        await tabs(page)
            .filter({ hasText: /^Seraphina$/ })
            .locator('[data-part=close]')
            .click();
        await expect(historyTabs(page)).toHaveCount(1);
        await expect(history(page).locator('[role=tab]')).toHaveCount(0);
    });
});
