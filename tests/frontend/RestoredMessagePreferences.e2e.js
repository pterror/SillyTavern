import { test, expect } from './fixtures.js';
import { testSetup } from './frontent-test-utils.js';

test.beforeEach(testSetup.awaitST);

test('creator subtitle and stream fade preferences are read again after reload', async ({ page }) => {
    await page.locator('#user-settings-button .drawer-toggle').click();
    const saved = page.waitForResponse(response => response.url().endsWith('/api/settings/state') && response.ok() && response.request().postDataJSON()?.name === 'aux_field');
    await page.locator('#aux_field').selectOption('creator');
    await saved;
    const fadeSaved = page.waitForResponse(response => response.url().endsWith('/api/settings/state') && response.ok() && response.request().postDataJSON()?.name === 'stream_fade_in');
    await page.locator('#stream_fade_in').check();
    await fadeSaved;
    await page.reload();
    await testSetup.awaitST({ page });
    expect(await page.evaluate(async () => {
        const { auxiliaryField, streamFadesIn } = await import('/scripts/power-user.js');
        return { subtitle: auxiliaryField(), fade: streamFadesIn() };
    })).toEqual({ subtitle: 'creator', fade: true });
});

