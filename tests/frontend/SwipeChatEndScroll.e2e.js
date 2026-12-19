import { test, expect } from './fixtures.js';
import { testSetup } from './frontent-test-utils.js';

test('swipe: keeps #chat scrolled to the end during fast ArrowLeft/ArrowRight swipes', async ({ page }) => {
    await page.setViewportSize({ width: 1400, height: 900 });
    await testSetup.awaitST({ page });
    await page.evaluate(async () => {
        // @ts-ignore
        const context = stTest.context();
        await context.openCharacterChat('default_Seraphina.png');
        for (let i = 0; i < 4; i++) {
            await context.sendMessageAsUser(`${'user line '.repeat(30)} ${i}`);
            await context.sendAs({ name: 'Seraphina', text: `${'reply text. '.repeat(80)}\n\n${'more text. '.repeat(80)} ${i}` });
        }
        for (const n of [170, 150, 190, 160]) await context.addSwipe(context.chat.length - 1, `${'alt text. '.repeat(n)}\n\n${'alt more. '.repeat(n)}`.trim());
    });
    const chat = page.locator('#chat');
    await chat.evaluate(el => {
        el.scrollTop = el.scrollHeight;
        // @ts-ignore
        window.awayFromEnd = [];
        el.addEventListener('scroll', () => {
            const max = el.scrollHeight - el.clientHeight;
            // @ts-ignore
            if (max - el.scrollTop > 10) window.awayFromEnd.push(`${Math.round(el.scrollTop)} of ${max}`);
        });
    });
    await page.keyboard.press('Escape');
    await page.evaluate(() => /** @type {HTMLElement} */ (document.activeElement)?.blur());
    for (const [key, gap] of /** @type {const} */ ([['ArrowLeft', 600], ['ArrowRight', 600], ['ArrowLeft', 120], ['ArrowRight', 120]])) {
        await chat.evaluate(el => { el.scrollTop = el.scrollHeight; });
        await page.waitForTimeout(1000);
        for (let i = 0; i < 5; i++) {
            await page.keyboard.press(key);
            await page.waitForTimeout(gap);
        }
    }
    await page.waitForTimeout(1000);
    // @ts-ignore
    expect(await page.evaluate(() => window.awayFromEnd)).toEqual([]);
});
