import { test, expect } from './fixtures.js';
import { testSetup } from './frontent-test-utils.js';

/** @param {import('@playwright/test').Page} page */
async function openDrawer(page) {
    const drawer = page.locator('#Backgrounds');
    if (!(await drawer.evaluate(el => el.classList.contains('openDrawer')))) await page.locator('#backgrounds-drawer-toggle').click();
    await expect(drawer).toHaveClass(/openDrawer/);
    await expect(page.locator('#bg_menu_content .bg_example').first()).toBeVisible();
    await expect.poll(() => drawer.evaluate(el => el.getAnimations({ subtree: true }).length)).toBe(0);
}

/**
 * @param {import('@playwright/test').Page} page
 * @param {string} file
 */
const systemThumb = (page, file) => page.locator(`#bg_menu_content .bg_example[bgfile="${file}"]`);

/** @param {import('@playwright/test').Page} page */
const currentBackground = page => page.locator('#bg1').evaluate(el => decodeURIComponent(el.style.backgroundImage));

/**
 * @param {import('@playwright/test').Page} page
 */
async function anotherBackground(page) {
    const files = await page.locator('#bg_menu_content .bg_example:not(.selected-background)').evaluateAll(els => els.map(el => el.getAttribute('bgfile')));
    const file = files.find(f => f && !f.startsWith('_'));
    if (!file) throw new Error('No other background to pick');
    return file;
}

/**
 * @param {import('@playwright/test').Locator} thumb
 * @param {string} action
 */
async function thumbAction(thumb, action) {
    await thumb.hover();
    await thumb.locator(`.jg-button[data-action="${action}"]`).click();
}

/** @param {import('@playwright/test').Page} page */
const dialog = page => page.locator('dialog.popup[open]');

test.describe('backgrounds', () => {
    test.beforeEach(testSetup.awaitST);

    test('shows a picked background in other tabs and after a reload', async ({ page }) => {
        await openDrawer(page);
        const file = await anotherBackground(page);
        await systemThumb(page, file).click();
        await expect(systemThumb(page, file)).toHaveClass(/selected-background/);
        await expect.poll(() => currentBackground(page)).toContain(`backgrounds/${file}`);

        const other = await page.context().newPage();
        await testSetup.awaitST({ page: other });
        await expect.poll(() => currentBackground(other)).toContain(`backgrounds/${file}`);

        const next = await anotherBackground(page);
        await systemThumb(page, next).click();
        await expect.poll(() => currentBackground(other), { timeout: 10000 }).toContain(`backgrounds/${next}`);
        await other.close();

        await page.reload();
        await testSetup.awaitST({ page });
        await expect.poll(() => currentBackground(page)).toContain(`backgrounds/${next}`);
    });

    test('lists the backgrounds put in a folder', async ({ page }) => {
        await openDrawer(page);
        const folder = 'E2E folder';
        await page.locator('#bg_add_folder_button').click();
        await dialog(page).locator('.popup-input').fill(folder);
        await dialog(page).locator('.popup-button-ok').click();
        const tile = page.locator('.bg_folder_tile', { hasText: folder });
        await expect(tile).toBeVisible();

        const file = await anotherBackground(page);
        await thumbAction(systemThumb(page, file), 'folder');
        await dialog(page).locator('label', { hasText: folder }).locator('input').check();
        await dialog(page).locator('.popup-button-ok').click();

        await tile.click();
        await expect(page.locator('#bg_current_folder_name')).toHaveText(folder);
        await expect(page.locator('#bg_menu_content .bg_example')).toHaveCount(1);
        await expect(systemThumb(page, file)).toBeVisible();
        await page.locator('#bg_back_to_folders').click();
        await expect(page.locator('#bg_menu_content .bg_example').nth(1)).toBeVisible();
    });

    test('lays every thumbnail out at the same size', async ({ page }) => {
        await openDrawer(page);
        const boxes = await page.locator('#bg_menu_content .bg_example').evaluateAll(els => els.map(el => el.getBoundingClientRect().toJSON()));
        for (const side of ['width', 'height']) {
            const lengths = boxes.map(box => box[side]);
            expect(Math.max(...lengths) - Math.min(...lengths), side).toBeLessThan(1);
        }
    });

    test('steps the thumbnail columns by a tile size that holds at another width', async ({ page }) => {
        await page.setViewportSize({ width: 390, height: 844 });
        await openDrawer(page);
        const columns = () => page.locator('#bg_menu_content').evaluate(el => getComputedStyle(el).gridTemplateColumns.split(' ').length);
        await expect.poll(columns).toBe(2);
        await page.locator('#bg_thumb_zoom_in').click();
        await expect.poll(columns).toBe(1);
        await expect(page.locator('#bg_thumb_zoom_in')).toBeDisabled();
        await page.locator('#bg_thumb_zoom_out').click();
        await page.locator('#bg_thumb_zoom_out').click();
        await expect.poll(columns).toBe(3);
        await page.setViewportSize({ width: 1400, height: 900 });
        await expect.poll(columns).toBeGreaterThan(3);
    });

    test('locks a background to the chat, and a shift-click picks beneath the lock', async ({ page }) => {
        const avatar = await page.evaluate(async () => {
            // @ts-ignore
            const headers = stTest.context().getRequestHeaders({ omitContentType: true });
            const form = new FormData();
            form.set('ch_name', 'Backdrop');
            form.set('first_mes', 'Hello.');
            return (await fetch('/api/characters/create', { method: 'POST', headers, body: form })).text();
        });
        await page.evaluate(async (avatar) => {
            // @ts-ignore
            await stTest.context().getCharacters();
            const { selectCharacterByAvatar } = await import('/script.js');
            await selectCharacterByAvatar(avatar);
        }, avatar);
        await expect(page.locator('#chat .mes[mesid="0"]')).toHaveCount(1);
        await openDrawer(page);

        const locked = await anotherBackground(page);
        await thumbAction(systemThumb(page, locked), 'lock');
        await expect(systemThumb(page, locked)).toHaveClass(/locked-background/);
        await expect.poll(() => currentBackground(page)).toContain(`backgrounds/${locked}`);

        const own = await anotherBackground(page);
        await systemThumb(page, own).click({ modifiers: ['Shift'] });
        await expect(systemThumb(page, own)).toHaveClass(/selected-background/);
        await expect.poll(() => currentBackground(page)).toContain(`backgrounds/${locked}`);

        await page.reload();
        await testSetup.awaitST({ page });
        await expect.poll(() => currentBackground(page)).toContain(`backgrounds/${locked}`);
        await openDrawer(page);
        await thumbAction(systemThumb(page, locked), 'unlock');
        await expect.poll(() => currentBackground(page)).toContain(`backgrounds/${own}`);
    });

    test('uses the fitting from the server', async ({ page }) => {
        await openDrawer(page);
        const current = await page.locator('#background_fitting').inputValue();
        const next = current === 'cover' ? 'contain' : 'cover';
        await page.locator('#background_fitting').selectOption(next);
        await expect(page.locator('#bg1')).toHaveClass(new RegExp(`\\b${next}\\b`));
        await page.reload();
        await testSetup.awaitST({ page });
        await expect(page.locator('#bg1')).toHaveClass(new RegExp(`\\b${next}\\b`));
    });
});
