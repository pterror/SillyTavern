import { test, expect } from './fixtures.js';
import { testSetup } from './frontent-test-utils.js';

/**
 * Records into `window.__tops`, once per frame, the topmost visible `.mes` as `<mesid>@<px below #chat top>`.
 * Samples from a ResizeObserver created each frame: it runs after the page's own ResizeObservers, the last code that
 * can scroll #chat before paint.
 * @param {import('@playwright/test').Page} page
 * @param {number} [mesId] record this message instead of the topmost visible one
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
 * @returns {Promise<string[]>} `window.__tops` with consecutive duplicates removed
 */
const topMessageChanges = page => page.evaluate(() => window['__tops'].filter((top, i, all) => i === 0 || top !== all[i - 1]));

/**
 * Scrolls #chat so the message's top edge sits `above` px above #chat's top edge, making it the topmost visible message.
 * @param {import('@playwright/test').Page} page
 * @param {number} mesId
 * @param {number} [above] in px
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
 * @param {string} css CSS height of the `.keeps-place-block` inserted into `.mes_text`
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

test.describe('#chat scroll anchoring, scrolled up', () => {
    test.beforeEach(async ({ page }) => {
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
    });

    test('keeps the top visible .mes in place when an earlier .mes grows and shrinks', async ({ page }) => {
        await readFrom(page, 5);
        await recordTopMessage(page);
        await growMessage(page, 2, '300px');
        await page.waitForTimeout(200);
        await growMessage(page, 2, '20px');
        await page.waitForTimeout(200);
        expect(await topMessageChanges(page)).toEqual(['5@-40']);
    });

    test('keeps the top visible .mes in place as an img in an earlier .mes loads', async ({ page }) => {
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

    test('keeps the top visible .mes in place when updateMessageBlock redraws an earlier .mes', async ({ page }) => {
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

    test('keeps the top visible .mes top edge in place when its own .mes_text grows', async ({ page }) => {
        await readFrom(page, 5, 150);
        await recordTopMessage(page);
        await growMessage(page, 5, '300px', 'start');
        await page.waitForTimeout(200);
        expect(await topMessageChanges(page)).toEqual(['5@-150']);
    });

    test('keeps the top visible .mes in place when a later .mes grows', async ({ page }) => {
        await readFrom(page, 5);
        await recordTopMessage(page);
        await growMessage(page, 6, '300px');
        await page.waitForTimeout(200);
        expect(await topMessageChanges(page)).toEqual(['5@-40']);
    });

    for (const [where, mesId] of /** @type {const} */ ([['above', 2], ['below', 7]])) {
        test(`keeps the top visible .mes in place when extra.media is added to a .mes ${where} it`, async ({ page }) => {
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

    test('keeps the top visible .mes in place when #show_more_messages adds earlier messages', async ({ page }) => {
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

    test('anchors to the scroll position a mouse wheel left', async ({ page }) => {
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

test('#chat: keeps the top visible .mes in place when an earlier .mes grows, without the describe hooks', async ({ page }) => {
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
