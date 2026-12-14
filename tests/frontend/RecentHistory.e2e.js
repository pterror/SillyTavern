import { test, expect } from './fixtures.js';
import { chatBox, testSetup } from './frontent-test-utils.js';

const MOD = process.platform === 'darwin' ? 'Meta' : 'Control';

/**
 * Seraphina's chat ended at "reply two", then switched to "other one", an alternative of "reply one" above it: the
 * line left ends at "reply two"
 * @param {import('@playwright/test').Page} page
 */
async function chatWithALineLeft(page) {
    await testSetup.awaitST({ page });
    await page.evaluate(async () => {
        // @ts-ignore
        const context = stTest.context();
        await context.openCharacterChat('default_Seraphina.png');
        await context.sendMessageAsUser('hello');
        await context.sendAs({ name: 'Seraphina', text: 'reply one' });
        await context.addSwipe(context.chat.length - 1, 'other one');
        await context.sendMessageAsUser('more');
        await context.sendAs({ name: 'Seraphina', text: 'reply two' });
    });
    await expect(page.locator('#chat .last_mes .mes_text')).toHaveText('reply two');
    await page.evaluate(async () => {
        // @ts-ignore
        const { chat } = stTest.context();
        const above = chat.find(m => m.mes === 'reply one');
        const response = await fetch('/api/chats/swipes', { method: 'POST', headers: stTest.context().getRequestHeaders(), body: JSON.stringify({ node_id: above.node_id }) });
        const other = (await response.json()).swipes.find(a => a.mes === 'other one');
        const { switchToNode } = await import('/scripts/node-navigation.js');
        await switchToNode(other.node_id);
    });
    await expect(page.locator('#chat .last_mes .mes_text')).toHaveText('other one');
    await expect(chatBox(page)).toHaveCount(1, { timeout: 10000 });
}

/** @param {import('@playwright/test').Page} page */
const tabs = page => page.locator('#tab_strip [role=tab]');
/** @param {import('@playwright/test').Page} page */
const historyTabs = page => tabs(page).filter({ hasText: 'Recent history' });
/** @param {import('@playwright/test').Page} page */
const history = page => page.locator('.page-tab[data-page="recentHistory"]:not([hidden])');
/** @param {import('@playwright/test').Page} page */
const rows = page => history(page).locator('.recent-history-entry');

test.describe('recent history', () => {
    test('opens from the options menu and palette and jumps to an entry', async ({ page }) => {
        await chatWithALineLeft(page);

        await page.locator('#options_button').click();
        await page.locator('#option_recent_history').click();
        await expect(history(page)).toBeVisible();
        await expect(history(page).locator('[role=tab][aria-selected=true]')).toHaveText('This chat');
        await expect(rows(page)).toHaveCount(2);
        await expect(rows(page).nth(0)).toContainText('other one');
        await expect(rows(page).nth(0)).toContainText('Now');
        await expect(rows(page).nth(1)).toContainText('reply two');
        const listed = await page.evaluate(async () => (await import('/script.js')).characterThumbnail('default_Seraphina.png'));
        await expect(rows(page).nth(0).locator('.avatar img')).toHaveAttribute('src', listed);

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

        await history(page).getByRole('tab', { name: 'All chats' }).click();
        await expect(history(page).locator('[role=tab][aria-selected=true]')).toHaveText('All chats');
        await expect(rows(page).first()).toContainText('other one');

        await rows(page).filter({ hasText: 'reply two' }).locator('.select_chat_block_wrapper').click();
        await expect(history(page)).toHaveCount(0);
        await expect(page.locator('#chat .last_mes .mes_text')).toHaveText('reply two');
    });

    test('acts on the chat tab the user was in last, one tab wherever it is opened from', async ({ page }) => {
        await chatWithALineLeft(page);
        await page.evaluate(async () => (await import('/scripts/new-ui-page.js')).newUi().recentHistory.open());
        await expect(historyTabs(page)).toHaveText('Recent history');
        await expect(history(page).locator('[role=tab][aria-selected=true]')).toHaveText('This chat');

        await tabs(page).first().click();
        await expect(tabs(page).first()).toHaveAttribute('aria-selected', 'true');
        await page.keyboard.press(`${MOD}+k`);
        await page.keyboard.type('recent history');
        await page.keyboard.press('Enter');
        await expect(historyTabs(page)).toHaveCount(1);
        await expect(historyTabs(page)).toHaveAttribute('aria-selected', 'true');
        await expect(history(page).locator('[role=tab][aria-selected=true]')).toHaveText('This chat');

        // With no chat tab left, it acts on no chat; closing the chat tab leaves it open.
        await tabs(page).filter({ hasText: /^Seraphina$/ }).locator('.tab-strip-close').click();
        await expect(historyTabs(page)).toHaveCount(1);
        await expect(history(page).locator('[role=tab]')).toHaveCount(0);
        await expect(rows(page).first()).toContainText('other one');
    });
});
