import { test, expect } from './fixtures.js';
import { act, createCharacters, currentTab, goToLine, messagesIn, testSetup } from './frontent-test-utils.js';
import { connectLlamaCpp, startLlamaCpp } from './llamacpp-mock.js';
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

test('a reply says which entries it used and marks the words that set them off, moving nothing', async ({ page }) => {
    test.setTimeout(120_000);
    const mock = await startLlamaCpp({ reply: n => `Mock reply ${n}.`, pieceDelayMs: 0 });
    try {
        await lineNamingIlse(page);
        const messages = messagesIn(page);
        const text = messages.nth(1).locator('.mes_text');
        await expect(text.getByRole('link')).toHaveCount(1, { timeout: 15000 });
        await connectLlamaCpp(page, mock.url, { streaming: true });
        const height = (await text.boundingBox())?.height;
        const marks = text.locator('.lore-mark');
        const count = messages.last().getByRole('button', { name: 'World Entries Used: 1' });
        const write = async (/** @type {string} */ typed) => {
            await page.getByRole('textbox', { name: 'Message', exact: true }).filter({ visible: true }).click();
            await page.keyboard.type(typed);
            await page.keyboard.press('Enter');
        };
        await expect(marks).toHaveCount(0);
        await write('Go on.');
        await expect(count).toBeVisible({ timeout: 15000 });
        await expect(marks).toHaveText(['Ilse Varro', 'ledger']);
        await expect(marks.first().getByRole('link')).toHaveText('Ilse Varro');
        await expect(marks.first()).not.toHaveClass(/trigger-mark-earlier/);
        expect((await text.boundingBox())?.height).toBe(height);

        // The later reply had the same words.
        await write('Her ledger?');
        await expect(messages).toHaveCount(6);
        await expect(count).toBeVisible({ timeout: 15000 });
        await expect(messages.nth(4).locator('.lore-mark')).toHaveText(['ledger']);
        await expect(marks).toHaveCount(2);

        await count.click();
        const panel = page.getByRole('region', { name: 'World Entries Used' });
        await expect(panel).toContainText('“ledger” in message #');
        await panel.getByRole('button', { name: 'Ilse Varro' }).click();
        await expectEntryOpen(page);
    } finally {
        await mock.close();
    }
});

test('with looks off in messages, a name is plain text in every tab the setting counts in, and still a link', async ({ page }) => {
    test.setTimeout(120_000);
    const text = await lineNamingIlse(page);
    const name = text.getByRole('link').locator('.named');
    await expect(name).toHaveText('Ilse Varro', { timeout: 15000 });
    const thing = await name.getAttribute('data-thing');
    await act(page, 'nameStyles.setDeclarations', { level: { thing }, state: 'rest', set: [{ property: 'color', value: 'rgb(255, 0, 255)' }], reset: [] });
    await act(page, 'nameStyles.setPicture', { level: { thing }, before: true, after: null });
    const box = text.getByRole('link');
    const picture = () => box.evaluate(element => getComputedStyle(element, '::before').display);
    await expect(name).toHaveCSS('color', 'rgb(255, 0, 255)');
    await expect.poll(picture).toBe('inline-block');

    await act(page, 'settings.set', { setting: 'theme/message_name_looks', level: 'user', value: false });
    await expect(name).toHaveCSS('color', await text.evaluate(element => getComputedStyle(element).color));
    await expect.poll(picture).toBe('none');
    await box.hover();
    await expect(page.locator('.wb-chat-card .named').first()).toHaveCSS('color', 'rgb(255, 0, 255)');
});

test('the name of a lorebook entry is opened by the keyboard', async ({ page }) => {
    test.setTimeout(120_000);
    const text = await lineNamingIlse(page);
    await text.getByRole('link').focus({ timeout: 15000 });
    await page.keyboard.press('Enter');
    await expectEntryOpen(page);
});
