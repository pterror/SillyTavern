import { test, expect } from './fixtures.js';

test.use({ freshAccount: true });

test('the welcome: OK saves firstRun false so the dialog does not reopen', async ({ page }) => {
    const storedFirstRun = () => page.evaluate(async () => {
        const { getRequestHeaders } = await import('/ui/entry.js');
        const data = await (await fetch('/api/settings/get', { method: 'POST', headers: getRequestHeaders(), body: '{}' })).json();
        return JSON.parse(data.settings).firstRun;
    });
    const onboardingPopup = page.locator('[data-kit=dialog]', { hasText: 'Welcome to SillyTavern!' });

    await page.goto('/');
    await expect(onboardingPopup).toBeVisible();
    await onboardingPopup.getByRole('button', { name: 'OK', exact: true }).click();

    await expect.poll(storedFirstRun).toBe(false);

    await page.reload();
    await page.evaluate(() => window['stTest'].context().ready);
    await page.waitForLoadState('networkidle');
    await expect(onboardingPopup).toHaveCount(0);
});
