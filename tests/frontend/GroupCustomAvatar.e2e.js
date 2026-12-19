import path from 'node:path';
import { test, expect } from './fixtures.js';
import { testSetup, openCharactersPage } from './frontent-test-utils.js';

const IMAGE = path.join(process.cwd(), '..', 'default', 'content', 'user-default.png');

/**
 * @param {import('@playwright/test').Page} page
 * @param {string} id
 */
function storedAvatarUrl(page, id) {
    return page.evaluate(async (id) => {
        // @ts-ignore
        const ctx = stTest.context();
        const response = await fetch('/api/groups/batch', { method: 'POST', headers: ctx.getRequestHeaders(), body: JSON.stringify({ ids: [id], fields: ['avatar_url'] }) });
        return response.ok ? (await response.json())[0]?.avatar_url ?? '' : `status ${response.status}`;
    }, id);
}

/**
 * @param {import('@playwright/test').Page} page
 * @param {string} id
 */
async function openGroupEditor(page, id) {
    await page.evaluate(async (id) => {
        const { openGroupById } = await import('/scripts/group-chats.js');
        await openGroupById(id);
    }, id);
    if (!(await page.locator('#group_avatar_preview').isVisible())) await page.locator('#charInfoDrawerIcon').click();
    await expect(page.locator('#group_avatar_preview')).toBeVisible();
}

test('group avatar: upload sets avatar_url, crop sets avatar_thumbnail, #rm_group_restore_avatar restores the collage', async ({ page }) => {
    await testSetup.awaitST({ page });
    const id = await page.evaluate(async () => {
        // @ts-ignore
        const ctx = stTest.context();
        const response = await fetch('/api/groups/create', { method: 'POST', headers: ctx.getRequestHeaders(), body: JSON.stringify({ name: 'Avatar group', members: ['default_Seraphina.png'] }) });
        if (!response.ok) throw new Error(`group create failed: ${response.status}`);
        return String((await response.json()).id);
    });
    await openGroupEditor(page, id);
    await expect(page.locator('#group_avatar_preview .collage_1')).toHaveCount(1);
    await expect(page.locator('#rm_group_restore_avatar')).toBeHidden();

    await page.locator('#group_avatar_button').setInputFiles(IMAGE);
    await expect.poll(() => storedAvatarUrl(page, id)).toMatch(/^\/user\/images\/.+\.png$/);
    await expect(page.locator('dialog.popup[open]')).toHaveCount(0);
    const stored = await storedAvatarUrl(page, id);
    const storedThumbnail = () => page.evaluate(async (id) => {
        // @ts-ignore
        const ctx = stTest.context();
        const response = await fetch('/api/groups/batch', { method: 'POST', headers: ctx.getRequestHeaders(), body: JSON.stringify({ ids: [id] }) });
        return (await response.json())[0]?.avatar_thumbnail ?? '';
    }, id);
    const uncropped = await storedThumbnail();
    expect(uncropped).toMatch(/^\/thumbnail\/s[0-9a-f]{64}\.c120x180\.full\.webp$/);
    expect(stored).not.toBe(uncropped);
    await expect(page.locator('#group_avatar_preview img').first()).toHaveAttribute('src', uncropped);
    await expect(page.locator('#rm_group_restore_avatar')).toBeVisible();

    await page.locator('#rm_group_crop_avatar').click();
    await expect(page.locator('dialog.popup[open] .cropper-container')).toBeVisible();
    await page.locator('dialog.popup[open] .popup-button-ok').click();
    await expect.poll(storedThumbnail).toMatch(/^\/thumbnail\/s[0-9a-f]{64}\.c120x180\.\d+-\d+-\d+-\d+\.webp$/);
    const url = await storedThumbnail();
    await expect(page.locator('#group_avatar_preview img').first()).toHaveAttribute('src', url);
    expect(await storedAvatarUrl(page, id)).toBe(stored);

    await page.reload();
    await testSetup.awaitST({ page });
    await openCharactersPage(page);
    await openGroupEditor(page, id);
    await expect(page.locator('#group_avatar_preview img').first()).toHaveAttribute('src', url);
    await expect(page.locator(`.characters-page-rows .group_select[data-grid="${id}"] img`).first()).toHaveAttribute('src', url);

    await page.locator('#rm_group_restore_avatar').click();
    await page.locator('.popup-button-ok').click();
    await expect.poll(() => storedAvatarUrl(page, id)).toBe('');
    await expect(page.locator('#group_avatar_preview img').first()).not.toHaveAttribute('src', url);
    await expect(page.locator('#rm_group_restore_avatar')).toBeHidden();
});
