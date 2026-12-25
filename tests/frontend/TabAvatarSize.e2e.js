import { test, expect } from './fixtures.js';
import { newTabButton, testSetup, windowTabs } from './frontent-test-utils.js';

const SERAPHINA = 'default_Seraphina.png';

/**
 * The boxes of a tab's avatar: the kit's element, each drawn image with its `object-fit`, and the tab title's font size.
 * @param {import('@playwright/test').Locator} tab
 */
const boxesOf = tab => tab.evaluate(tab => {
    const box = (/** @type {Element} */ element) => {
        const { left, top, width, height } = element.getBoundingClientRect();
        return { left, top, width, height };
    };
    const avatar = /** @type {HTMLElement} */ (tab.querySelector('[data-kit=avatar]'));
    const title = /** @type {HTMLElement} */ (tab.querySelector('[data-part=title]'));
    return {
        avatar: box(avatar),
        font: parseFloat(getComputedStyle(title).fontSize),
        images: [...avatar.querySelectorAll('img')].map(img => ({ ...box(img), fit: getComputedStyle(img).objectFit })),
    };
});

test.describe('a tab avatar', () => {
    test.beforeEach(async ({ page }) => {
        await testSetup.awaitST({ page });
    });

    test('is a square of 1.5 times the tab text, its picture filling it, cropped to cover', async ({ page }) => {
        await page.evaluate(async (avatar) => {
            // @ts-ignore
            await stTest.context().openCharacterChat(avatar);
        }, SERAPHINA);
        const tab = windowTabs(page).first();
        await expect(tab.locator('[data-kit=avatar] img')).toHaveCount(1);
        const { avatar, font, images: [image] } = await boxesOf(tab);
        expect(avatar.width).toBeCloseTo(font * 1.5, 0);
        expect(avatar.height).toBeCloseTo(avatar.width, 0);
        expect(image).toEqual({ ...avatar, fit: 'cover' });
    });

    test('draws a group collage of two as two halves of the square', async ({ page }) => {
        await page.evaluate(async (first) => {
            // @ts-ignore
            const ctx = stTest.context();
            const form = new FormData();
            form.set('ch_name', 'Second');
            const created = await fetch('/api/characters/create', { method: 'POST', headers: ctx.getRequestHeaders({ omitContentType: true }), body: form });
            if (!created.ok) throw new Error(`create failed: ${created.status}`);
            await ctx.getCharacters();
            const members = [first, await created.text()];
            const response = await fetch('/api/groups/create', { method: 'POST', headers: ctx.getRequestHeaders(), body: JSON.stringify({ name: 'Pair', members }) });
            if (!response.ok) throw new Error(`group create failed: ${response.status}`);
            const { openGroupById } = await import('/scripts/group-chats.js');
            await openGroupById(String((await response.json()).id));
        }, SERAPHINA);
        const tab = windowTabs(page).first();
        await expect(tab).toContainText('Pair');
        await expect(tab.locator('[data-kit=avatar][data-collage="2"] img')).toHaveCount(2);
        const { avatar, font, images } = await boxesOf(tab);
        expect(avatar.width).toBeCloseTo(font * 1.5, 0);
        expect(avatar.height).toBeCloseTo(avatar.width, 0);
        const half = avatar.width / 2;
        expect(images).toEqual([
            { left: avatar.left, top: avatar.top, width: half, height: avatar.height, fit: 'cover' },
            { left: avatar.left + half, top: avatar.top, width: half, height: avatar.height, fit: 'cover' },
        ]);
    });

    test("in a Recent row is 2:3 at the row's height, its picture filling it", async ({ page }) => {
        await page.evaluate(async (avatar) => {
            // @ts-ignore
            await stTest.context().openCharacterChat(avatar);
            // @ts-ignore
            await stTest.context().sendMessageAsUser('hello');
        }, SERAPHINA);
        await newTabButton(page).click();
        const row = page
            .locator('#tab_strip .layout-launcher')
            .getByRole('treegrid', { name: 'Recent', exact: true })
            .getByRole('row')
            .filter({ hasText: 'hello' });
        await expect(row.locator('[data-kit=avatar] img')).toHaveCount(1);
        const { avatar, image, row: box } = await row.evaluate(row => {
            const box = (/** @type {Element} */ element) => {
                const { left, top, width, height } = element.getBoundingClientRect();
                return { left, top, width, height };
            };
            const avatar = /** @type {HTMLElement} */ (row.querySelector('[data-kit=avatar]'));
            const img = /** @type {HTMLElement} */ (avatar.querySelector('img'));
            return { avatar: box(avatar), image: { ...box(img), fit: getComputedStyle(img).objectFit }, row: box(row) };
        });
        expect(avatar.height).toBeGreaterThan(box.height / 2);
        expect(avatar.top).toBeGreaterThanOrEqual(box.top);
        expect(avatar.top + avatar.height).toBeLessThanOrEqual(box.top + box.height);
        expect(avatar.width / avatar.height).toBeCloseTo(2 / 3, 2);
        expect(image).toEqual({ ...avatar, fit: 'cover' });
    });
});
