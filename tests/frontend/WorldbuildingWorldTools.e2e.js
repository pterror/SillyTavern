import { test, expect } from './fixtures.js';
import { testSetup } from './frontent-test-utils.js';
import { openWorld, worldsPane } from './worlds.js';

const SHELF = 'Shelf';
const LIBRARY = 'Library';
const COUNT = 300;

const shelf = Object.fromEntries(Array.from({ length: COUNT }, (_, i) => [i, {
    uid: i,
    key: [`thing${i}`, `alias${i}`],
    keysecondary: [],
    comment: i % 3 === 0 ? '' : `Book ${i}`,
    content: `Book ${i} is here.`,
    constant: false,
    selective: true,
    order: 100,
    position: 0,
    disable: i % 6 === 5,
    probability: 100,
    useProbability: true,
    displayIndex: i,
}]));
const library = { 0: { uid: 0, key: ['shelved'], comment: 'Shelved', content: 'Shelved.', displayIndex: 0 } };

test.use({
    freshAccount: true,
    upstreamFiles: {
        [`worlds/${SHELF}.json`]: JSON.stringify({ entries: shelf }),
        [`worlds/${LIBRARY}.json`]: JSON.stringify({ entries: library }),
    },
});

const pane = (/** @type {import('@playwright/test').Page} */ page) => worldsPane(page);

test.describe('world tools', () => {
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

    test('#wi_character_strategy select works by keyboard and pointer', async ({ page }) => {
        await pane(page).getByRole('button', { name: 'Switch world' }).click();
        await pane(page).getByRole('menuitem', { name: 'Activation settings…' }).click();
        const panel = pane(page).getByRole('dialog', { name: 'Activation settings' });
        const control = panel.getByRole('combobox', { name: 'Insertion Strategy' });
        await expect(control).toHaveAttribute('id', 'wi_character_strategy');
        // A press on its label focuses the select without opening it, as on a native select (since ca7e3e7a0, where
        // Select became interact's headless select).
        await panel.locator('.wi-settings-name').getByText('Insertion Strategy', { exact: true }).click();
        await expect(control).toBeFocused();
        await expect(control).toHaveAttribute('aria-expanded', 'false');
        await control.press('ArrowDown');
        await expect(control).toHaveAttribute('aria-expanded', 'true');
        await control.press('g');
        const option = panel.getByRole('option', { name: 'Global Lore First', exact: true });
        await expect(option).toHaveAttribute('data-active', '');
        await expect(control).toHaveAttribute('aria-activedescendant', await option.getAttribute('id'));
        await control.press('Enter');
        await expect(control).toHaveAttribute('aria-expanded', 'false');
        await expect(control).toContainText('Global Lore First');
        await control.click();
        await panel.getByRole('option', { name: 'Character Lore First', exact: true }).click();
        await expect(control).toContainText('Character Lore First');
        await expect(control).toHaveAttribute('aria-expanded', 'false');
        await expect(panel).toBeVisible();
        await expect.poll(() => page.evaluate(async () => {
            const { newUi } = await import('/ui/entry.js');
            return newUi().settings.value('world_info/character_strategy');
        })).toBe('character_first');
    });

});
