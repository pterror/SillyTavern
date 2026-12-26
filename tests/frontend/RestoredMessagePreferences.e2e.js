import { test, expect } from './fixtures.js';
import { testSetup } from './frontent-test-utils.js';

test.beforeEach(testSetup.awaitST);

test('creator subtitle and stream fade preferences are read again after reload', async ({ page }) => {
    await page.locator('#user-settings-button .drawer-toggle').click();
    const saved = page.waitForResponse(response => response.url().endsWith('/api/settings/state') && response.ok() && response.request().postDataJSON()?.name === 'aux_field');
    await page.locator('#aux_field').selectOption('creator');
    await saved;
    await page.locator('#stream_fade_in').check();
    await expect.poll(() => page.evaluate(async () => (await import('/scripts/new-ui-page.js')).newUi().settings.applied('stream_fade_in'))).toBe(true);
    await page.reload();
    await testSetup.awaitST({ page });
    expect(await page.evaluate(async () => {
        const [{ auxiliaryField }, { newUi }] = await Promise.all([import('/scripts/power-user.js'), import('/scripts/new-ui-page.js')]);
        return { subtitle: auxiliaryField(), fade: newUi().settings.applied('stream_fade_in') };
    })).toEqual({ subtitle: 'creator', fade: true });
});

