import { test, expect } from './fixtures.js';
import { testSetup, chatBox } from './frontent-test-utils.js';

test('marks only a message on its last swipe', async ({ page }) => {
    /** @type {string[]} */
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await testSetup.awaitST({ page });
    await page.evaluate(async () => {
        // @ts-ignore
        await stTest.context().executeSlashCommandsWithOptions('/go Seraphina');
    });
    const greeting = page.locator('#chat .mes[mesid="0"]');
    await expect(greeting).toHaveCount(1, { timeout: 10000 });
    // @ts-ignore
    const before = await page.evaluate(() => stTest.context().siblingsOf(stTest.context().chat[0]).count);
    await page.evaluate(async () => {
        // @ts-ignore
        await stTest.context().SlashCommandParser.commands['addswipe'].callback({ quiet: 'true' }, 'Another greeting.');
    });
    // @ts-ignore
    await expect.poll(() => page.evaluate(() => stTest.context().siblingsOf(stTest.context().chat[0]))).toMatchObject({ index: 0, count: expect.any(Number) });
    // @ts-ignore
    expect(await page.evaluate(() => stTest.context().siblingsOf(stTest.context().chat[0]).count)).toBeGreaterThan(before);
    await expect(greeting).not.toHaveClass(/\blast_swipe\b/);

    await chatBox(page).focus();
    await page.keyboard.press('Control+ArrowUp');
    await page.waitForTimeout(300);
    expect(errors).toEqual([]);
});
