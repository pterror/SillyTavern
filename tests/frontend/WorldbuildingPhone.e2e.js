import { test, expect } from './fixtures.js';
import { createCharacters, goToLine, messagesIn, testSetup } from './frontent-test-utils.js';
import { closeWorlds, makeWorld, useInEveryChat, worldsPane } from './worlds.js';

const PHONE = { width: 390, height: 844 };

const ENTRIES = {
    0: { uid: 0, key: ['The Lantern House'], keysecondary: [], comment: 'The Lantern House', content: 'The inn at the top of the stairs.', displayIndex: 0, extensions: { names: ['The Lantern House'] } },
    1: { uid: 1, key: ['Ilse Varro', 'ledger'], keysecondary: [], comment: 'Ilse Varro', content: 'Ilse keeps the Lantern House and its ledger.', displayIndex: 1, extensions: { names: ['Ilse Varro'], relations: [{ kind: 1, target: 0, position: 'a' }] } },
};

test.describe('worlds page on a phone', () => {
    test.beforeEach(testSetup.awaitST);

    test('tapping a .chat-name opens .wb-chat-sheet as a bottom sheet', async ({ page }) => {
        test.setTimeout(120_000);
        const book = 'Phone';
        await makeWorld(page, book, ENTRIES, { relationKinds: [{ id: 1, name: 'in' }] });
        await closeWorlds(page);
        await useInEveryChat(page, book);
        const [teller] = await createCharacters(page, ['Teller'], { greetings: ['Hello.'] });
        await goToLine(page, [teller], [{ text: 'We go to Ilse Varro.' }]);
        const link = messagesIn(page).last().locator('.mes_text .chat-name');
        await expect(link).toHaveCount(1, { timeout: 15000 });
        await page.setViewportSize(PHONE);
        await link.click();
        const sheet = page.locator('.wb-chat-sheet');
        await expect(sheet).toBeVisible();
        await expect(page.getByRole('dialog', { name: 'Ilse Varro' })).toBeVisible();
        await expect(sheet).toContainText('in: The Lantern House');
        await expect(sheet.getByText('Ilse Varro', { exact: true }).first()).toBeVisible();
        await expect(sheet).toContainText('Ilse keeps the Lantern House and its ledger.');
        await expect.poll(async () => {
            const box = await sheet.boundingBox();
            return Math.round((box?.y ?? 0) + (box?.height ?? 0));
        }).toBe(PHONE.height);
        await expect(worldsPane(page)).toBeHidden();

        await page.locator('.wb-chat-scrim').click({ position: { x: 20, y: 20 } });
        await expect(sheet).toBeHidden();
        await link.click();
        await sheet.getByRole('button', { name: 'Open' }).click();
        await expect(sheet).toBeHidden();
        await expect(worldsPane(page).locator('.wb-entry .wb-entry-name')).toContainText('Ilse Varro', { timeout: 10000 });
    });

    test('shows regions in one column and opens .wb-entry over them', async ({ page }) => {
        test.setTimeout(90_000);
        const book = 'Phone';
        await makeWorld(page, book, ENTRIES, { relationKinds: [{ id: 1, name: 'in' }] });
        await page.setViewportSize(PHONE);
        const pane = worldsPane(page);
        const region = pane.locator('.wb-region', { hasText: 'The Lantern House' });
        await expect(region).toBeVisible();
        const card = region.locator('.wb-card', { hasText: 'Ilse Varro' });
        const [regionBox, cardBox] = [await region.boundingBox(), await card.boundingBox()];
        expect(cardBox?.width).toBeGreaterThan((regionBox?.width ?? 0) - 40);
        await expect(pane.getByRole('button', { name: 'New entry' })).toBeVisible();
        await expect.poll(async () => (await pane.locator('.wb-head .wb-search input').boundingBox())?.width).toBeLessThan(2);

        await card.locator('.wb-card-open').click();
        const entry = pane.locator('.wb-entry');
        await expect(entry.locator('.wb-entry-name')).toContainText('Ilse Varro');
        await expect(pane.locator('.wb-head')).toBeHidden();
        await expect(entry.locator('.wb-phone-rels')).toHaveText('in: The Lantern House');
        await expect(entry.locator('.wb-rels')).toBeHidden();

        await entry.getByRole('button', { name: 'Back to world' }).click();
        await expect(pane.locator('.wb-entry')).toHaveCount(0);
        await expect(pane.locator('.wb-head')).toBeVisible();
        await expect(region).toBeVisible();
    });
});
