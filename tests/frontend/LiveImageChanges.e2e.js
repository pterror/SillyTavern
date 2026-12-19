import path from 'node:path';
import { test, expect } from './fixtures.js';
import { createPersona, inPersonasPage, personaRows, testSetup } from './frontent-test-utils.js';

const IMAGE = path.join(process.cwd(), '..', 'default', 'content', 'user-default.png');
const MEMBER = 'default_Seraphina.png';
const CROPPED = /\.\d+-\d+-\d+-\d+\.webp$/;

/**
 * @param {import('@playwright/test').Page} page
 * @param {string[]} members
 */
function createGroup(page, members) {
    return page.evaluate(async (members) => {
        // @ts-ignore
        const ctx = stTest.context();
        const response = await fetch('/api/groups/create', { method: 'POST', headers: ctx.getRequestHeaders(), body: JSON.stringify({ name: 'Live group', members }) });
        if (!response.ok) throw new Error(`group create failed: ${response.status}`);
        return String((await response.json()).id);
    }, members);
}

/**
 * @param {import('@playwright/test').Page} page
 * @param {string} id
 */
function openGroup(page, id) {
    return page.evaluate(async (id) => {
        const { openGroupById } = await import('/scripts/group-chats.js');
        await openGroupById(id);
    }, id);
}

/**
 * @param {import('@playwright/test').Page} page
 * @param {string} id
 * @returns {Promise<Record<string, any> | null>}
 */
function heldGroup(page, id) {
    return page.evaluate(async (id) => {
        const { groupsStore } = await import('/scripts/group-store.js');
        return JSON.parse(JSON.stringify(groupsStore.get(id) ?? null));
    }, id);
}

/**
 * @param {import('@playwright/test').Page} page
 * @param {string} id
 * @param {string} member
 */
async function collageThumbnail(page, id, member) {
    return (await heldGroup(page, id))?.member_thumbnails?.[member] ?? '';
}

/**
 * @param {import('@playwright/test').Page} page
 * @param {string} id
 */
async function avatarThumbnail(page, id) {
    return (await heldGroup(page, id))?.avatar_thumbnail ?? '';
}

/**
 * @param {import('@playwright/test').Page} page
 */
async function showGroupEditor(page) {
    if (!(await page.locator('#group_avatar_preview').isVisible())) await page.locator('#charInfoDrawerIcon').click();
}

/**
 * @param {import('@playwright/test').Page} page
 */
async function anotherTab(page) {
    const other = await page.context().newPage();
    await testSetup.awaitST({ page: other });
    return other;
}

test.describe('cross-tab sync', () => {
    test.beforeEach(testSetup.awaitST);

    test('syncs a cropped group avatar_thumbnail to another tab', async ({ page }) => {
        const id = await createGroup(page, [MEMBER]);
        await openGroup(page, id);
        await showGroupEditor(page);
        await page.locator('#group_avatar_button').setInputFiles(IMAGE);
        await expect.poll(() => avatarThumbnail(page, id)).toMatch(/\.full\.webp$/);

        const other = await anotherTab(page);
        await openGroup(other, id);
        await expect.poll(() => avatarThumbnail(other, id)).toMatch(/\.full\.webp$/);

        await page.locator('#rm_group_crop_avatar').click();
        await page.locator('dialog.popup[open] .popup-button-ok').click();
        await expect.poll(() => avatarThumbnail(page, id)).toMatch(CROPPED);
        await expect.poll(() => avatarThumbnail(other, id), { timeout: 10000 }).toMatch(CROPPED);
        await other.close();
    });

    test('syncs a member crop to member_thumbnails in both tabs', async ({ page }) => {
        const id = await createGroup(page, [MEMBER]);
        await openGroup(page, id);
        const other = await anotherTab(page);
        await openGroup(other, id);
        const collage = (/** @type {import('@playwright/test').Page} */ tab) => collageThumbnail(tab, id, MEMBER);
        await expect.poll(() => collage(other)).toMatch(/\.webp$/);
        const before = await collage(page);

        const status = await page.evaluate(async (avatar) => {
            // @ts-ignore
            const ctx = stTest.context();
            const response = await fetch('/api/characters/crop', { method: 'POST', headers: ctx.getRequestHeaders(), body: JSON.stringify({ avatar_url: avatar, crop: { x: 0, y: 0, width: 100, height: 150 } }) });
            return response.status;
        }, MEMBER);
        expect(status).toBe(200);

        await expect.poll(() => collage(page), { timeout: 10000 }).toMatch(/\.0-0-100-150\.webp$/);
        await expect.poll(() => collage(other), { timeout: 10000 }).toMatch(/\.0-0-100-150\.webp$/);
        expect(await collage(page)).not.toBe(before);
        await other.close();
    });

    test('syncs an edited persona description to another tab', async ({ page }) => {
        const avatar = await createPersona(page, 'Recorded');
        const other = await anotherTab(page);
        await inPersonasPage(page, async (personas) => {
            await personas.locator(`.persona-row[data-avatar="${avatar}"]`).click();
            await expect(personas.locator('.persona-editor')).toHaveAttribute('data-avatar', avatar);
            const box = personas.locator('.persona-description-box');
            await box.locator('.fa-pencil').click();
            await page.keyboard.insertText('Written in the first tab');
            await box.locator('.fa-check').click();
            await expect(personas.locator(`.persona-row[data-avatar="${avatar}"] .persona-description`)).toHaveText('Written in the first tab');
        });

        await expect.poll(async () => (await personaRows(other, [avatar]))[0]?.description, { timeout: 10000 }).toBe('Written in the first tab');
        await other.close();
    });
});
