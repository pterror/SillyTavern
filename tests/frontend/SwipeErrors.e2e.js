import { test, expect } from './fixtures.js';
import { testSetup } from './frontent-test-utils.js';

if (process.env.PLAYWRIGHT_CHROME_PATH) {
    test.use({ launchOptions: { executablePath: process.env.PLAYWRIGHT_CHROME_PATH } });
}

test('asks to reload on a build mismatch without writing', async ({ page }) => {
    await testSetup.awaitST({ page });
    await page.evaluate(() => document.querySelector('meta[name="st-build"]')?.setAttribute('content', 'a build before the server\'s'));
    /** @type {string[]} */
    const writes = [];
    page.on('request', r => {
        const url = new URL(r.url());
        if (r.method() !== 'GET' && url.pathname.startsWith('/api/')) writes.push(url.pathname);
    });
    const build = await page.evaluate(async () => (await fetch('/api/frontend/build', { cache: 'no-store' })).headers.get('X-ST-Build'));
    expect(build).toMatch(/./);

    const notice = page.locator('[data-kit="notices"] [data-kit="status"]', { hasText: 'SillyTavern was updated. Reload to keep going.' });
    await expect(notice).toHaveCount(1);
    await expect(notice.getByRole('button', { name: 'Reload' })).toBeVisible();
    const sent = await page.evaluate(async () => {
        // @ts-ignore
        const headers = stTest.context().getRequestHeaders();
        return fetch('/api/chats/message/append', { method: 'POST', headers, body: '{}' }).then(() => 'sent', (/** @type {Error} */ error) => error.name);
    });
    expect(sent).toBe('PageOutdatedError');
    // eslint-disable-next-line playwright/no-wait-for-timeout
    await page.waitForTimeout(1500);
    expect(writes).toEqual([]);
    await expect(notice).toHaveCount(1);
});
