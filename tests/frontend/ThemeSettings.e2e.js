import { test, expect } from './fixtures.js';
import { testSetup } from './frontent-test-utils.js';

/**
 * @param {import('@playwright/test').Page} page
 * @param {string} type
 * @param {unknown} payload
 */
async function act(page, type, payload) {
    return page.evaluate(async ({ type, payload }) => {
        const { actingSession, connected } = await import('/scripts/request-headers.js');
        return connected.session.act(actingSession(), type, payload);
    }, { type, payload });
}

test('presets.all.switchOn: applies the Azure theme, also after reload', async ({ page }) => {
    await testSetup.awaitST({ page });
    const shownTheme = () => page.evaluate(async () => {
        const { newUi } = await import('/scripts/new-ui-page.js');
        const [main_text_color, shadow_width] = ['main_text_color', 'shadow_width'].map(key => newUi().settings.value(`theme/${key}`));
        return { main_text_color, shadow_width, css: document.documentElement.style.getPropertyValue('--SmartThemeBodyColor') };
    });
    // Bundled themes are "Copy From" sources, not presets a user has (bf469de56): store Azure from its source first.
    expect((await act(page, 'presets.all.create', { name: 'Azure', builtIn: 'theme/Azure' })).ok).toBe(true);
    expect((await act(page, 'presets.all.switchOn', { name: 'Azure' })).ok).toBe(true);
    const azure = { main_text_color: 'rgba(171, 198, 223, 1)', shadow_width: 5, css: 'rgba(171, 198, 223, 1)' };
    await expect.poll(shownTheme).toEqual(azure);
    await page.reload();
    await testSetup.awaitST({ page });
    expect(await shownTheme()).toEqual(azure);
});

test('main_text_color: sets --SmartThemeBodyColor after reload', async ({ page }) => {
    await testSetup.awaitST({ page });
    const color = 'rgba(12, 34, 56, 1)';
    expect(await page.evaluate(async color => (await import('/scripts/new-ui-page.js')).newUi().settings.setValue('theme/main_text_color', color), color)).toBe(true);
    await page.reload();
    await testSetup.awaitST({ page });
    expect(await page.evaluate(() => document.documentElement.style.getPropertyValue('--SmartThemeBodyColor'))).toBe(color);
});

