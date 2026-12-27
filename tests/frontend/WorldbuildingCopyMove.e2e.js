import { test, expect } from './fixtures.js';
import { testSetup } from './frontent-test-utils.js';
import { openWorld, worldsPane } from './worlds.js';

const SHELF = 'Shelf';
const LIBRARY = 'Library';
const COUNT = 300;

const entry = (/** @type {number} */ i, /** @type {string} */ text) => ({
    uid: i,
    key: [`thing${i}`],
    keysecondary: [],
    comment: `${text} ${i}`,
    content: `${text} ${i} is here.`,
    constant: false,
    selective: true,
    order: 100,
    position: 0,
    disable: i % 6 === 5,
    probability: 100,
    useProbability: true,
    displayIndex: i,
});
const shelf = Object.fromEntries(Array.from({ length: COUNT }, (_, i) => [i, entry(i, 'Book')]));
const library = Object.fromEntries([0, 1, 2].map(i => [i, entry(i, 'Shelved')]));

test.use({
    freshAccount: true,
    upstreamFiles: {
        [`worlds/${SHELF}.json`]: JSON.stringify({ entries: shelf }),
        [`worlds/${LIBRARY}.json`]: JSON.stringify({ entries: library }),
    },
});

const pane = (/** @type {import('@playwright/test').Page} */ page) => worldsPane(page);
const card = (/** @type {import('@playwright/test').Page} */ page, /** @type {string} */ name) =>
    pane(page).locator('.wb-card', { has: page.locator('.wb-card-name', { hasText: new RegExp(`^${name}$`) }) });

/**
 * Entry count per world name, as the page has them.
 * @param {import('@playwright/test').Page} page
 * @returns {Promise<Record<string, number>>}
 */
async function counts(page) {
    return page.evaluate(async () => {
        const { newUi } = await import('/ui/entry.js');
        return Object.fromEntries((newUi().worldbuilding.worlds() ?? []).map(world => [world.name, world.entries]));
    });
}

test.describe('copying and moving entries between worlds', () => {
    test.beforeEach(async ({ page }) => {
        await page.goto('/');
        const onboarding = page.locator('[data-kit=dialog]', { hasText: 'Welcome to SillyTavern!' });
        if (await onboarding.waitFor({ timeout: 5000 }).then(() => true, () => false)) {
            await testSetup.awaitFreshST({ page });
        } else {
            await testSetup.awaitST({ page });
        }
        await openWorld(page, SHELF);
    });

    test('puts an entry in a second world, moves one and duplicates one from its card', async ({ page }) => {
        const before = await counts(page);
        await card(page, 'Book 10').hover();
        await card(page, 'Book 10').locator('.wb-card-more').click();
        await pane(page).getByRole('menuitem', { name: 'Add to world…' }).click();
        await pane(page).getByRole('menuitem', { name: LIBRARY }).click();
        await expect.poll(async () => (await counts(page))[LIBRARY]).toBe(before[LIBRARY] + 1);
        expect((await counts(page))[SHELF]).toBe(before[SHELF]);
        await expect(card(page, 'Book 10')).toHaveCount(1);

        await card(page, 'Book 11').hover();
        await card(page, 'Book 11').locator('.wb-card-more').click();
        await pane(page).getByRole('menuitem', { name: 'Move to world…' }).click();
        await pane(page).getByRole('menuitem', { name: LIBRARY }).click();
        await expect(card(page, 'Book 11')).toHaveCount(0);
        await expect.poll(async () => counts(page)).toEqual({ ...before, [SHELF]: before[SHELF] - 1, [LIBRARY]: before[LIBRARY] + 2 });

        await card(page, 'Book 12').hover();
        await card(page, 'Book 12').locator('.wb-card-more').click();
        await pane(page).getByRole('menuitem', { name: 'Duplicate' }).click();
        await expect(card(page, 'Book 12')).toHaveCount(2);
        const names = await pane(page).locator('.wb-card-name').allTextContents();
        expect(names.indexOf('Book 12') + 1).toBe(names.lastIndexOf('Book 12'));

        await openWorld(page, LIBRARY);
        await expect(card(page, 'Book 10')).toHaveCount(1);
        await expect(card(page, 'Book 11')).toHaveCount(1);
    });

});
