import { test, expect } from './fixtures.js';
import { testSetup } from './frontent-test-utils.js';
import { openWorld } from './worlds.js';

const NAME = 'Big World';
const COUNT = 300;

// An upstream world file with a realistic mix: some off, some always in, some with secondary keys, some into the chat.
const entries = Object.fromEntries(Array.from({ length: COUNT }, (_, i) => [i, {
    uid: i,
    key: [`thing${i}`, `alias${i}`],
    keysecondary: i % 7 === 0 && i > 0 ? [`also${i}`] : [],
    comment: `Entry ${i}`,
    content: `Entry ${i} is about thing ${i}.`,
    constant: i % 25 === 0,
    selective: true,
    selectiveLogic: i % 7 === 0 ? 2 : 0,
    order: 100,
    position: i % 11 === 0 ? 4 : 0,
    depth: 4,
    disable: i % 8 === 3,
    probability: 100,
    useProbability: true,
    displayIndex: i,
}]));
const OFF = Object.values(entries).filter(entry => entry.disable).length;

test.use({ freshAccount: true, upstreamFiles: { [`worlds/${NAME}.json`]: JSON.stringify({ entries }) } });

const pane = (/** @type {import('@playwright/test').Page} */ page) => page.locator('#Worldbuilding');
const card = (/** @type {import('@playwright/test').Page} */ page, /** @type {number} */ i) =>
    pane(page).locator('.wb-card', { has: page.locator('.wb-card-name', { hasText: new RegExp(`^Entry ${i}$`) }) });

/**
 * @param {import('@playwright/test').Page} page
 * @param {number} uid
 */
async function storedEntry(page, uid) {
    return page.evaluate(async (uid) => {
        const { getRequestHeaders } = await import('/scripts/request-headers.js');
        const entryResponse = await fetch('/api/worldinfo/entry/get', { method: 'POST', headers: getRequestHeaders(), body: JSON.stringify({ name: 'Big World', uid }) });
        return (await entryResponse.json()).entry;
    }, uid);
}

test.describe('large world page', () => {
    test.beforeEach(async ({ page }) => {
        // The account is the worker's: only its first page shows the onboarding.
        await page.goto('/');
        const onboarding = page.locator('dialog[open] .onboarding');
        if (await onboarding.waitFor({ timeout: 5000 }).then(() => true, () => false)) {
            await testSetup.awaitFreshST({ page });
        } else {
            await testSetup.awaitST({ page });
        }
        await openWorld(page, NAME);
    });

    test('counts every entry including disabled ones', async ({ page }) => {
        expect(OFF).toBeGreaterThan(30);
        await expect(pane(page).locator('.wb-landing-meta')).toContainText(`${COUNT} entries`);
    });

    test('shows an entry\'s keys without its names on a card', async ({ page }) => {
        await card(page, 2).locator('.wb-card-open').click();
        await pane(page).locator('.wb-names').getByRole('button', { name: 'Add name' }).click();
        await pane(page).locator('.wb-names').getByRole('textbox', { name: 'Name' }).fill('Second');
        await page.keyboard.press('Enter');
        await expect(pane(page).locator('.wb-names').getByLabel('“Second”, name', { exact: true })).toBeVisible();
        await pane(page).locator('.wb-rels-world').click();
        await expect(card(page, 2).locator('.wb-card-triggers .wb-key')).toHaveText(['thing2', 'alias2']);
    });

    test('sets every legacy placement field from the "Entry settings" sentence', async ({ page }) => {
        await card(page, 7).locator('.wb-card-open').click();
        await pane(page).locator('.wb-triggers .wb-tok').click();
        await pane(page).getByRole('option', { name: 'All of', exact: true }).click();
        await expect.poll(async () => (await storedEntry(page, 7)).selectiveLogic).toBe(3);
        await expect(pane(page).locator('.wb-triggers .wb-tok')).toHaveText('All of');
        await pane(page).getByRole('button', { name: 'Entry settings' }).click();
        const sentence = pane(page).getByRole('dialog', { name: 'Entry settings' });
        const more = async (/** @type {string} */ offer) => {
            await sentence.getByRole('button', { name: '+ More' }).click();
            await expect(sentence.locator('.wb-choice', { hasText: 'Secondary' })).toHaveCount(0);
            await sentence.locator('.wb-choice', { hasText: offer }).click();
        };

        await sentence.getByRole('button', { name: 'Before character' }).click();
        await sentence.getByRole('option', { name: 'At depth' }).click();
        await sentence.getByRole('button', { name: 'System' }).click();
        await sentence.getByRole('option', { name: 'Assistant' }).click();
        await expect.poll(async () => (await storedEntry(page, 7))).toMatchObject({ position: 4, role: 2 });

        await more('Non-recursable');
        await expect.poll(async () => (await storedEntry(page, 7)).excludeRecursion).toBe(true);
        await expect(sentence).toContainText('Non-recursable');

        await more('Group weight');
        await sentence.getByRole('textbox', { name: 'Group weight' }).fill('250');
        await page.keyboard.press('Enter');
        await expect.poll(async () => (await storedEntry(page, 7)).groupWeight).toBe(250);

        await more('Additional matching sources');
        await sentence.getByRole('option', { name: 'Scenario' }).click();
        await expect.poll(async () => (await storedEntry(page, 7)).matchScenario).toBe(true);

        await more('Generation triggers');
        await sentence.getByRole('option', { name: 'Swipe' }).click();
        await expect.poll(async () => (await storedEntry(page, 7)).triggers).toEqual(['swipe']);

        await sentence.getByRole('button', { name: 'Remove Non-recursable' }).click();
        await expect.poll(async () => (await storedEntry(page, 7)).excludeRecursion).toBe(false);
    });
});
