import { test, expect } from './fixtures.js';
import { testSetup } from './frontent-test-utils.js';

const IMAGE = '/img/ai4.png';
const IMAGE_SRC = /\/img\/ai4\.png$/;

/** @param {import('@playwright/test').Page} page */
async function awaitAppReady(page) {
    await page.evaluate(() => new Promise(resolve => {
        const { eventSource, eventTypes } = window['stTest'].context();
        eventSource.once(eventTypes.APP_READY, resolve);
    }));
}

/** @param {import('@playwright/test').Page} page */
function lightbox(page) {
    return page.locator('.img_enlarged_container img.img_enlarged');
}

/**
 * @param {import('@playwright/test').Page} page
 */
async function expectLightboxThenClose(page) {
    await expect(lightbox(page)).toBeVisible();
    await expect(lightbox(page)).toHaveAttribute('src', IMAGE_SRC);
    await page.keyboard.press('Escape');
    await expect(page.locator('.img_enlarged_container')).toHaveCount(0);
}

/**
 * @param {import('@playwright/test').Page} page
 * @param {boolean} value
 */
async function setClickToEdit(page, value) {
    await page.evaluate(async (value) => {
        const { power_user } = await import('/scripts/power-user.js');
        power_user.click_to_edit = value;
    }, value);
}

test.describe('user HTML image lightbox', () => {
    test.beforeEach(testSetup.awaitST);

    test.beforeEach(async ({ page }) => {
        await awaitAppReady(page);
        await page.setViewportSize({ width: 1400, height: 900 });
    });

    test.describe('chat message', () => {
        test.beforeEach(async ({ page }) => {
            await page.evaluate((image) => {
                const context = window['stTest'].context();
                const message = {
                    name: 'Lightbox',
                    is_user: false,
                    is_system: false,
                    send_date: new Date().toISOString(),
                    mes: 'message words',
                    extra: {
                        reasoning: `reasoning words\n\n<img src="${image}" alt="in reasoning">`,
                        bias: `<img src="${image}" alt="in bias">`,
                    },
                };
                context.chat.push(message);
                context.addOneMessage(message);
            }, IMAGE);
            await expect(page.locator('#chat .mes').last().locator('.mes_text')).toHaveText('message words');
        });

        for (const clickToEdit of [true, false]) {
            test(`opens a reasoning block image in the lightbox (click to edit ${clickToEdit ? 'on' : 'off'})`, async ({ page }) => {
                await setClickToEdit(page, clickToEdit);
                const message = page.locator('#chat .mes').last();
                await message.locator('.mes_reasoning_details').evaluate(el => el.setAttribute('open', ''));
                const image = message.locator('.mes_reasoning img');
                await expect(image).toBeVisible();
                await expect(image).toHaveCSS('cursor', 'pointer');

                await image.click();

                await expectLightboxThenClose(page);
                await expect(page.locator('.mes_editor')).toHaveCount(0);
                await expect(page.locator('.reasoning_editor')).toHaveCount(0);
            });
        }

        test('opens a bias image in the lightbox', async ({ page }) => {
            const image = page.locator('#chat .mes').last().locator('.mes_bias img');
            await expect(image).toBeVisible();
            await expect(image).toHaveCSS('cursor', 'pointer');

            await image.click();

            await expectLightboxThenClose(page);
        });
    });
});
