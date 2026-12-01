import { test, expect } from './fixtures.js';
import { testSetup } from './frontent-test-utils.js';

/**
 * Starts recording, as each frame is painted, which message is the topmost in view and where its top edge is below the
 * chat's: measured by a size observer made in the frame, which runs after the page's own size observers, the last that
 * may move it before the frame is painted
 * @param {import('@playwright/test').Page} page
 * @param {number} [mesId] the message to record instead of the topmost in view
 */
async function recordTopMessage(page, mesId) {
    await page.evaluate((mesId) => {
        const chat = /** @type {HTMLElement} */ (document.getElementById('chat'));
        const top = () => {
            const edge = chat.getBoundingClientRect().top + chat.clientTop;
            const message = mesId === undefined
                ? [...chat.querySelectorAll(':scope > .mes')].find(m => m.getBoundingClientRect().bottom > edge)
                : chat.querySelector(`:scope > .mes[mesid="${mesId}"]`);
            return message ? `${message.getAttribute('mesid')}@${Math.round(message.getBoundingClientRect().top - edge)}` : 'none';
        };
        /** @type {string[]} */
        const tops = window['__tops'] = [];
        /** @type {ResizeObserver | null} */
        let last = null;
        const sample = () => {
            last?.disconnect();
            last = new ResizeObserver(() => { tops.push(top()); });
            last.observe(chat);
            requestAnimationFrame(sample);
        };
        requestAnimationFrame(sample);
    }, mesId);
    await expect.poll(() => page.evaluate(() => window['__tops'].length)).toBeGreaterThan(2);
}

/**
 * @param {import('@playwright/test').Page} page
 * @returns {Promise<string[]>} each change of the topmost message in view, or of where it is, since recording started
 */
const topMessageChanges = page => page.evaluate(() => window['__tops'].filter((top, i, all) => i === 0 || top !== all[i - 1]));

/**
 * Scrolls the chat so the top edge of a message is above the chat's: the message is the topmost in view, cut by the edge
 * @param {import('@playwright/test').Page} page
 * @param {number} mesId
 * @param {number} [above] how far its top edge is above the chat's, in pixels
 */
async function readFrom(page, mesId, above = 40) {
    await page.evaluate(({ mesId, above }) => {
        const chat = /** @type {HTMLElement} */ (document.getElementById('chat'));
        const message = /** @type {HTMLElement} */ (chat.querySelector(`:scope > .mes[mesid="${mesId}"]`));
        chat.scrollTop += message.getBoundingClientRect().top - chat.getBoundingClientRect().top + above;
    }, { mesId, above });
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
}

/**
 * @param {import('@playwright/test').Page} page
 * @param {number} mesId
 * @param {string} css the height of a block put at the start or the end of its text
 * @param {'start' | 'end'} where
 */
function growMessage(page, mesId, css, where = 'end') {
    return page.evaluate(({ mesId, css, where }) => {
        const text = /** @type {HTMLElement} */ (document.querySelector(`#chat .mes[mesid="${mesId}"] .mes_text`));
        let block = /** @type {HTMLElement | null} */ (text.querySelector('.keeps-place-block'));
        if (!block) {
            block = document.createElement('div');
            block.className = 'keeps-place-block';
            if (where === 'start') text.prepend(block); else text.append(block);
        }
        block.style.height = css;
    }, { mesId, css, where });
}

test.describe('a chat not pinned to its end', () => {
    test.beforeEach(async ({ page }) => {
        await page.setViewportSize({ width: 1280, height: 700 });
        await testSetup.awaitST({ page });
        await page.evaluate(async () => {
            (await import('/scripts/view-state.js')).setViewState('power_user.auto_scroll_chat_to_bottom', false);
            // @ts-ignore
            await stTest.context().openCharacterChat('default_Seraphina.png');
        });
        await expect(page.locator('#chat .mes[mesid="0"]')).toHaveCount(1, { timeout: 10000 });
        for (let i = 0; i < 8; i++) {
            // @ts-ignore
            await page.evaluate(async i => stTest.context().sendMessageAsUser(`message ${i}\n${'line\n'.repeat(10)}`), i);
        }
        await expect(page.locator('#chat .mes')).toHaveCount(9);
    });

    test('keeps the topmost message in view in place when a message above it grows and shrinks', async ({ page }) => {
        await readFrom(page, 5);
        await recordTopMessage(page);
        await growMessage(page, 2, '300px');
        await page.waitForTimeout(200);
        await growMessage(page, 2, '20px');
        await page.waitForTimeout(200);
        expect(await topMessageChanges(page)).toEqual(['5@-40']);
    });

    test('keeps the topmost message in view in place as an image above it loads', async ({ page }) => {
        /** @type {() => void} */
        let release = () => {};
        const held = new Promise(resolve => { release = () => resolve(undefined); });
        await page.route('**/keeps-place.svg', async (route) => {
            await held;
            await route.fulfill({ contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="300" height="300"/>' });
        });
        await readFrom(page, 5);
        await page.evaluate(() => {
            const image = document.createElement('img');
            image.src = '/keeps-place.svg';
            document.querySelector('#chat .mes[mesid="2"] .mes_text')?.append(image);
        });
        await recordTopMessage(page);
        release();
        await expect.poll(() => page.evaluate(() => /** @type {HTMLImageElement} */ (document.querySelector('#chat .mes[mesid="2"] img')).naturalHeight)).toBeGreaterThan(0);
        await page.waitForTimeout(200);
        expect(await topMessageChanges(page)).toEqual(['5@-40']);
    });

    test('keeps the topmost message in view in place when a message above it is drawn again', async ({ page }) => {
        await readFrom(page, 5);
        await recordTopMessage(page);
        await page.evaluate(async () => {
            const { updateMessageBlock } = await import('/script.js');
            const { chat } = await import('/scripts/chat-state.js');
            chat[2].mes = 'short';
            updateMessageBlock(2, chat[2]);
        });
        await expect(page.locator('#chat .mes[mesid="2"] .mes_text')).toHaveText('short');
        await page.waitForTimeout(200);
        expect(await topMessageChanges(page)).toEqual(['5@-40']);
    });

    test('keeps the top edge of the topmost message in view in place when its own text grows', async ({ page }) => {
        await readFrom(page, 5, 150);
        await recordTopMessage(page);
        await growMessage(page, 5, '300px', 'start');
        await page.waitForTimeout(200);
        expect(await topMessageChanges(page)).toEqual(['5@-150']);
    });

    test('keeps what is in view in place when a message below it grows', async ({ page }) => {
        await readFrom(page, 5);
        await recordTopMessage(page);
        await growMessage(page, 6, '300px');
        await page.waitForTimeout(200);
        expect(await topMessageChanges(page)).toEqual(['5@-40']);
    });

    for (const [where, mesId] of /** @type {const} */ ([['above', 2], ['below', 7]])) {
        test(`keeps the topmost message in view in place as media is added to a message ${where} it`, async ({ page }) => {
            /** @type {() => void} */
            let release = () => {};
            const held = new Promise(resolve => { release = () => resolve(undefined); });
            await page.route('**/keeps-place-media.svg', async (route) => {
                await held;
                await route.fulfill({ contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="300" height="300"/>' });
            });
            await readFrom(page, 5);
            await recordTopMessage(page);
            await page.evaluate(async (mesId) => {
                const { updateMessageBlock } = await import('/script.js');
                const { chat } = await import('/scripts/chat-state.js');
                chat[mesId].extra = { ...chat[mesId].extra, media: [{ url: '/keeps-place-media.svg', type: 'image', source: 'api' }] };
                updateMessageBlock(mesId, chat[mesId]);
            }, mesId);
            await page.waitForTimeout(300);
            release();
            await expect(page.locator(`#chat .mes[mesid="${mesId}"] .mes_img`)).toHaveJSProperty('complete', true);
            await page.waitForTimeout(500);
            expect(await topMessageChanges(page)).toEqual(['5@-40']);
        });
    }

    test('keeps the topmost message in view in place when earlier messages are shown above it', async ({ page }) => {
        await page.evaluate(async () => {
            const { power_user } = await import('/scripts/power-user.js');
            const { clearChat, printMessages } = await import('/script.js');
            power_user.chat_truncation = 4;
            await clearChat();
            await printMessages();
        });
        await expect(page.locator('#chat .mes')).toHaveCount(4);
        await page.evaluate(() => { document.getElementById('chat').scrollTop = 0; });
        await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
        await recordTopMessage(page, 5);
        const [before] = await topMessageChanges(page);
        expect(before).toMatch(/^5@\d+$/);
        await page.locator('#show_more_messages').click();
        await expect(page.locator('#chat .mes')).toHaveCount(8);
        await page.waitForTimeout(200);
        expect(await topMessageChanges(page)).toEqual([before]);
    });

    test('keeps its place after the person scrolls, from where they scrolled to', async ({ page }) => {
        await readFrom(page, 5);
        const chat = await page.locator('#chat').boundingBox();
        await page.mouse.move(chat.x + chat.width / 2, chat.y + chat.height / 2);
        await page.mouse.wheel(0, -250);
        await page.waitForTimeout(500);
        await recordTopMessage(page);
        const [before] = await topMessageChanges(page);
        expect(before).not.toBe('5@-40');
        await growMessage(page, 1, '300px');
        await page.waitForTimeout(200);
        expect(await topMessageChanges(page)).toEqual([before]);
    });
});

test('keeps the topmost message in view in place with auto-scroll on when not at the end', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 700 });
    await testSetup.awaitST({ page });
    await page.evaluate(async () => {
        // @ts-ignore
        await stTest.context().openCharacterChat('default_Seraphina.png');
    });
    await expect(page.locator('#chat .mes[mesid="0"]')).toHaveCount(1, { timeout: 10000 });
    for (let i = 0; i < 8; i++) {
        // @ts-ignore
        await page.evaluate(async i => stTest.context().sendMessageAsUser(`message ${i}\n${'line\n'.repeat(10)}`), i);
    }
    await expect(page.locator('#chat .mes')).toHaveCount(9);
    await readFrom(page, 5);
    await recordTopMessage(page);
    await growMessage(page, 2, '300px');
    await page.waitForTimeout(200);
    expect(await topMessageChanges(page)).toEqual(['5@-40']);
});
