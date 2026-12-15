import { test, expect } from './fixtures.js';
import { testSetup, charactersButton, openCharactersPage } from './frontent-test-utils.js';

async function awaitAppReady(page) {
    await page.evaluate(() => new Promise(resolve => {
        const { eventSource, eventTypes } = window['stTest'].context();
        eventSource.once(eventTypes.APP_READY, resolve);
    }));
}

/**
 * @param {import('@playwright/test').Page} page
 */
async function openChatWithCharacterMessage(page) {
    const name = 'ZoomedAvatarLightbox';
    await openCharactersPage(page);
    await charactersButton(page, 'create').click();
    await page.locator('#character_name_pole').fill(name);
    await page.locator('#create_button').evaluate(el => el.click());
    await page.waitForFunction(n => window['stTest'].context().name2 === n, name);
    await page.evaluate(async (name) => {
        await window['stTest'].context().sendAs({ name, text: 'hello' });
    }, name);
    await expect(page.locator('#chat .mes .avatar').first()).toBeVisible();
    // The Characters page beside the chat narrows it, so that the chat would cover the zoomed avatar.
    await page.locator('#rail [data-command="page.open.characters"]').click();
    await expect(page.locator('.characters-page')).toBeHidden();
    await page.locator('#chat').click({ position: { x: 10, y: 10 } });
}

test.describe('Zoomed avatar lightbox', () => {
    test.beforeEach(testSetup.awaitST);

    test.beforeEach(async ({ page }) => {
        await awaitAppReady(page);
        await page.setViewportSize({ width: 1400, height: 900 });
        await openChatWithCharacterMessage(page);
        await page.locator('#chat .mes .avatar').first().click();
        await expect(page.locator('.zoomed_avatar[forChar] .zoomed_avatar_img')).toBeVisible();
    });

    test('shows the zoomed avatar\'s image in the lightbox on click', async ({ page }) => {
        const zoomedImage = page.locator('.zoomed_avatar[forChar] .zoomed_avatar_img');
        await expect(zoomedImage).toHaveAttribute('src', /.+/);
        const src = await zoomedImage.evaluate(img => /** @type {HTMLImageElement} */ (img).src);
        await expect(zoomedImage).toHaveCSS('cursor', 'pointer');

        await zoomedImage.click();

        const enlarged = page.locator('.img_enlarged_container img.img_enlarged');
        await expect(enlarged).toBeVisible();
        await expect.poll(() => enlarged.evaluate(img => /** @type {HTMLImageElement} */ (img).src)).toBe(src);
        await expect(page.locator('.zoomed_avatar[forChar]')).toHaveCount(1);
    });

    test('closes from the close button without opening the lightbox', async ({ page }) => {
        await page.locator('.zoomed_avatar[forChar]').hover();
        await page.locator('.zoomed_avatar[forChar] .dragClose').click();

        await expect(page.locator('.zoomed_avatar[forChar]')).toHaveCount(0);
        await expect(page.locator('.img_enlarged_container')).toHaveCount(0);
    });

    test('does not open the lightbox from the drag handle', async ({ page }) => {
        await page.locator('.zoomed_avatar[forChar] .drag-grabber').evaluate(el => el.click());

        await expect(page.locator('.zoomed_avatar[forChar]')).toHaveCount(1);
        await expect(page.locator('.img_enlarged_container')).toHaveCount(0);
    });
});
