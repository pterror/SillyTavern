import { test, expect } from './fixtures.js';
import { testSetup } from './frontent-test-utils.js';

const backupsPage = (/** @type {import('@playwright/test').Page} */ page) => page.locator('.page-tab[data-page="backups"]:not([hidden])');

/** @param {import('@playwright/test').Page} page */
async function openBackups(page) {
    await page.evaluate(async () => (await import('/scripts/new-ui-page.js')).newUi().tabs.openPage('backups'));
    await expect(backupsPage(page).getByRole('heading', { name: 'Backups', exact: true })).toBeVisible();
}

test.describe('Backups page', () => {
    test.beforeEach(testSetup.awaitST);

    test('makes a settings snapshot, shows it and asks before restoring it', async ({ page }) => {
        await openBackups(page);
        const rows = backupsPage(page).getByRole('treegrid', { name: 'Settings Snapshots', exact: true }).getByRole('row');
        const before = await rows.count();
        await backupsPage(page).getByRole('button', { name: 'Make a Snapshot', exact: true }).click();
        await expect(rows).toHaveCount(before + 1);

        await rows.first().click();
        const shown = page.getByRole('dialog').filter({ hasText: 'settings_' });
        await expect.poll(() => shown.evaluate(dialog => dialog.querySelector('textarea')?.value ?? dialog.textContent)).toContain('"power_user"');
        await shown.getByRole('button', { name: 'Restore…', exact: true }).click();
        const question = page.getByRole('dialog', { name: 'Restore Snapshot', exact: true });
        await expect(question).toContainText('The present settings are replaced');
        await question.getByRole('button', { name: 'Cancel', exact: true }).click();
        await expect(page.getByRole('dialog')).toHaveCount(0);
    });

    test('downloads the backup as one file', async ({ page }) => {
        await openBackups(page);
        const [download] = await Promise.all([
            page.waitForEvent('download'),
            backupsPage(page).getByRole('button', { name: 'Download Backup', exact: true }).click(),
        ]);
        expect(download.suggestedFilename()).toMatch(/\.zip$/);
    });
});

test('UI Language… on the Appearance page changes the language of the texts', async ({ page }) => {
    await testSetup.awaitST({ page });
    await page.evaluate(async () => (await import('/scripts/new-ui-page.js')).newUi().tabs.openPage('settings-appearance'));
    await page.locator('.page-tab[data-page="settings-appearance"]:not([hidden])').getByRole('button', { name: 'UI Language…', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'UI Language', exact: true });
    await dialog.getByRole('combobox').click();
    await page.getByRole('option', { name: /German/ }).click();
    await expect.poll(() => page.evaluate(() => localStorage.getItem('language'))).toBe('de-de');
    await testSetup.awaitST({ page });
    await page.evaluate(async () => (await import('/scripts/new-ui-page.js')).newUi().tabs.openPage('backups'));
    await expect(backupsPage(page).getByRole('button', { name: 'Backup herunterladen', exact: true })).toBeVisible();
});
