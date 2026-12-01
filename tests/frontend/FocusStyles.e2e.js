import { test, expect } from './fixtures.js';
import { testSetup } from './frontent-test-utils.js';

if (process.env.PLAYWRIGHT_CHROME_PATH) {
    test.use({ launchOptions: { executablePath: process.env.PLAYWRIGHT_CHROME_PATH } });
}

test.beforeEach(testSetup.awaitST);

test('renders the outlined bookmark icon in the Font Awesome regular face', async ({ page }) => {
    const icon = page.locator('#message_template .mes_bookmark_add');
    const face = await icon.evaluate(el => {
        const style = getComputedStyle(el, '::before');
        return { family: style.fontFamily, weight: style.fontWeight };
    });
    expect(face.family).toContain('Font Awesome 6 Free');
    expect(face.weight).toBe('400');
    const loaded = await page.evaluate(async () => (await document.fonts.load('400 16px "Font Awesome 6 Free"', '')).map(f => f.weight));
    expect(loaded).toEqual(['400']);
});
