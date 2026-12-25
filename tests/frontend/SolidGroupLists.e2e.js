import { test, expect } from './fixtures.js';
import { testSetup, openCharactersPage } from './frontent-test-utils.js';

test('.st-select-popover: highlights hovered and active options with a transparent --SmartThemeBorderColor', async ({ page }) => {
    await testSetup.awaitST({ page });
    await openCharactersPage(page);
    await page.evaluate(() => document.documentElement.style.setProperty('--SmartThemeBorderColor', 'transparent'));
    const trigger = page.locator('.characters-page-sort .st-select-trigger');
    await trigger.click();
    const options = page.locator('.st-select-popover:visible [role="option"]');
    const option = options.last();
    const before = await option.evaluate(element => getComputedStyle(element).backgroundColor);
    await option.hover();
    await expect.poll(() => option.evaluate(element => getComputedStyle(element).backgroundColor)).not.toBe(before);
    await expect.poll(() => option.evaluate(element => getComputedStyle(element).backgroundColor)).not.toBe('rgba(0, 0, 0, 0)');
    await trigger.press('Home');
    await expect(options.first()).toHaveAttribute('data-active', '');
    await expect.poll(() => options.first().evaluate(element => getComputedStyle(element).backgroundColor)).not.toBe('rgba(0, 0, 0, 0)');
});
