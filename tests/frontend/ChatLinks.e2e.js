import { test, expect } from './fixtures.js';
import { createCharacters, currentTab, goToLine, messagesIn, testSetup } from './frontent-test-utils.js';
import { closeWorlds, makeWorld, useInEveryChat, worldsPane } from './worlds.js';

const BOOK = 'Linked';
const ENTRY = { uid: 0, key: ['Ilse Varro', 'ledger'], keysecondary: [], comment: 'Ilse Varro', content: 'Ilse keeps the Lantern House and its ledger.', extensions: { names: ['Ilse Varro'] } };

/** @param {import('@playwright/test').Page} page */
async function lineNamingIlse(page) {
    await testSetup.awaitST({ page });
    await makeWorld(page, BOOK, { 0: ENTRY });
    await closeWorlds(page);
    await useInEveryChat(page, BOOK);
    const [teller] = await createCharacters(page, ['Teller'], { greetings: ['Hello.'] });
    await goToLine(page, [teller], [{ text: 'We go to Ilse Varro, and her ledger.' }]);
    return messagesIn(page).last().locator('.mes_text');
}

/** @param {import('@playwright/test').Page} page */
async function expectEntryOpen(page) {
    await expect(worldsPane(page).locator('.wb-entry .wb-entry-name')).toContainText('Ilse Varro', { timeout: 10000 });
    await expect(currentTab(page)).toHaveAccessibleName(`Worlds · ${BOOK}`);
}

test('the name of a lorebook entry in a message tells of the entry and opens it', async ({ page }) => {
    test.setTimeout(120_000);
    const text = await lineNamingIlse(page);
    const link = text.getByRole('link');
    await expect(link).toHaveText('Ilse Varro', { timeout: 15000 });
    await expect(text).toHaveText('We go to Ilse Varro, and her ledger.');

    await link.hover();
    const card = page.locator('.wb-chat-card');
    await expect(card.locator('.wb-entry-title')).toHaveText('Ilse Varro');
    await expect(card.locator('.wb-entry-readonly')).toHaveText('Ilse keeps the Lantern House and its ledger.');
    await page.mouse.move(0, 0);
    await expect(card).toBeHidden();

    await link.click();
    await expectEntryOpen(page);
});

test('the name of a lorebook entry is opened by the keyboard', async ({ page }) => {
    test.setTimeout(120_000);
    const text = await lineNamingIlse(page);
    await text.getByRole('link').focus({ timeout: 15000 });
    await page.keyboard.press('Enter');
    await expectEntryOpen(page);
});
