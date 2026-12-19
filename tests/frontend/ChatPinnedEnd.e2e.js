import { test, expect } from './fixtures.js';
import { testSetup } from './frontent-test-utils.js';

/** @param {import('@playwright/test').Page} page */
const distanceFromEnd = page => page.evaluate(() => {
    const chat = /** @type {HTMLElement} */ (document.getElementById('chat'));
    return Math.round(chat.scrollHeight - chat.scrollTop - chat.clientHeight);
});

test.describe('#chat pinned to the bottom', () => {
    test.beforeEach(async ({ page }) => {
        await page.setViewportSize({ width: 1280, height: 700 });
        await testSetup.awaitST({ page });
        await page.evaluate(async () => {
            // @ts-ignore
            await stTest.context().openCharacterChat('default_Seraphina.png');
        });
        await expect(page.locator('#chat .mes[mesid="0"]')).toHaveCount(1, { timeout: 10000 });
        for (let i = 0; i < 6; i++) {
            // @ts-ignore
            await page.evaluate(async i => stTest.context().sendMessageAsUser(`message ${i}\n${'line\n'.repeat(10)}`), i);
        }
        await expect(page.locator('#chat .mes')).toHaveCount(7);
        await page.evaluate(() => {
            const chat = /** @type {HTMLElement} */ (document.getElementById('chat'));
            chat.scrollTop = chat.scrollHeight;
        });
        await expect.poll(() => distanceFromEnd(page)).toBeLessThanOrEqual(1);
    });

    test('stays at the bottom as a .mes_text grows and shrinks', async ({ page }) => {
        await page.evaluate(() => {
            const block = document.createElement('div');
            block.className = 'pin-test-block';
            block.style.height = '300px';
            document.querySelector('#chat .mes[mesid="3"] .mes_text')?.append(block);
        });
        await expect.poll(() => distanceFromEnd(page)).toBeLessThanOrEqual(1);
        await page.evaluate(() => { /** @type {HTMLElement} */ (document.querySelector('#chat .pin-test-block')).style.height = '600px'; });
        await expect.poll(() => distanceFromEnd(page)).toBeLessThanOrEqual(1);
        await page.evaluate(() => { /** @type {HTMLElement} */ (document.querySelector('#chat .pin-test-block')).style.height = '20px'; });
        await expect.poll(() => distanceFromEnd(page)).toBeLessThanOrEqual(1);
    });

    test('unpins on a wheel scroll while content grows', async ({ page }) => {
        await page.evaluate(() => {
            const block = document.createElement('div');
            block.className = 'pin-test-block';
            document.querySelector('#chat .mes[mesid="6"] .mes_text')?.append(block);
            let height = 0;
            const grow = () => {
                if (!block.isConnected) return;
                block.style.height = `${height += 2}px`;
                requestAnimationFrame(grow);
            };
            requestAnimationFrame(grow);
        });
        const box = /** @type {{ x: number, y: number, width: number, height: number }} */ (await page.locator('#chat').boundingBox());
        await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
        await page.mouse.wheel(0, -300);
        await expect.poll(() => distanceFromEnd(page)).toBeGreaterThan(150);
        await page.evaluate(() => document.querySelector('#chat .pin-test-block')?.remove());
    });

    test('keeps scrollTop when scrolled up and content grows', async ({ page }) => {
        await page.evaluate(() => {
            const chat = /** @type {HTMLElement} */ (document.getElementById('chat'));
            chat.scrollTop = chat.scrollHeight - chat.clientHeight - 200;
        });
        await expect.poll(() => distanceFromEnd(page)).toBeGreaterThan(150);
        await page.evaluate(() => {
            const block = document.createElement('div');
            block.style.height = '300px';
            document.querySelector('#chat .mes[mesid="6"] .mes_text')?.append(block);
        });
        await page.waitForTimeout(300);
        expect(await distanceFromEnd(page)).toBeGreaterThan(150);
    });
});
