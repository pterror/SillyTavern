import { test, expect } from './fixtures.js';
import { testSetup, chatBox } from './frontent-test-utils.js';

test('.last_swipe: set on a greeting only while it is on its last opening; Control+ArrowUp throws nothing', async ({ page }) => {
    /** @type {string[]} */
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await testSetup.awaitST({ page });
    await page.evaluate(async () => {
        // @ts-ignore
        await stTest.context().openCharacterChat('default_Seraphina.png');
    });
    const greeting = page.locator('#chat .mes[mesid="0"]');
    await expect(greeting).toHaveCount(1, { timeout: 10000 });
    // @ts-ignore
    const before = await page.evaluate(() => stTest.context().siblingsOf(stTest.context().chat[0]).count);
    await page.evaluate(async () => {
        // @ts-ignore
        await stTest.context().addSwipe(0, 'Another greeting.');
    });
    // @ts-ignore
    const place = () => page.evaluate(() => stTest.context().siblingsOf(stTest.context().chat[0]));
    // The new opening goes right before the greeting, which stays last (a7adbff59).
    await expect.poll(async () => { const { index, count } = await place(); return count > before && index === count - 1; }).toBe(true);
    await expect(greeting).toHaveClass(/\blast_swipe\b/);
    await page.evaluate(async () => {
        const { swipe } = await import('/script.js');
        const { SWIPE_DIRECTION, SWIPE_SOURCE } = await import('/scripts/constants.js');
        const { siblingNameAt } = await import('/scripts/node-navigation.js');
        await swipe(null, SWIPE_DIRECTION.LEFT, { source: SWIPE_SOURCE.SWIPE_PICKER, forceMesId: 0, forceSibling: await siblingNameAt(0, 0) });
    });
    await expect.poll(async () => (await place()).index).toBe(0);
    await expect(greeting).not.toHaveClass(/\blast_swipe\b/);

    await chatBox(page).focus();
    await page.keyboard.press('Control+ArrowUp');
    await page.waitForTimeout(300);
    expect(errors).toEqual([]);
});
