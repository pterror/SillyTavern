import zlib from 'node:zlib';
import { test, expect } from './fixtures.js';
import { testSetup, openCharacterManagementDrawer } from './frontent-test-utils.js';

const STILL = /^\/thumbnail\/s[0-9a-f]{64}\.c120x180\.(?:full|\d+-\d+-\d+-\d+)\.webp$/;

/**
 * @param {import('@playwright/test').Page} page
 * @param {{ x: number, y: number, width: number, height: number } | null} crop null chooses no crop
 */
async function chooseCrop(page, crop) {
    const popup = page.locator('dialog.popup[open]');
    await expect(popup.locator('.cropper-container')).toBeVisible();
    if (crop === null) {
        await popup.locator('.popup-button-custom', { hasText: 'No crop' }).click();
        return;
    }
    await page.evaluate((crop) => {
        const img = document.querySelector('dialog.popup[open] .popup-crop-image');
        // @ts-ignore
        $(img).cropper('setData', crop);
    }, crop);
    await popup.locator('.popup-button-ok').click();
}

/**
 * @param {import('@playwright/test').Page} page
 * @param {string} avatar
 */
async function openCharacter(page, avatar) {
    await openCharacterManagementDrawer(page);
    await page.evaluate(async (avatar) => {
        // @ts-ignore
        await stTest.context().getCharacters();
        const { selectCharacterByAvatar } = await import('/script.js');
        await selectCharacterByAvatar(avatar);
    }, avatar);
    await expect(page.locator('#avatar_url_pole')).toHaveValue(avatar, { timeout: 10000 });
}

/**
 * @param {number} r
 * @param {number} g
 * @param {number} b
 */
function solidPng(r, g, b) {
    const crcTable = Array.from({ length: 256 }, (_, n) => {
        let c = n;
        for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
        return c >>> 0;
    });
    const crc = (/** @type {Buffer} */ buf) => {
        let c = 0xffffffff;
        for (const byte of buf) c = crcTable[(c ^ byte) & 0xff] ^ (c >>> 8);
        return (c ^ 0xffffffff) >>> 0;
    };
    const chunk = (/** @type {string} */ name, /** @type {Buffer} */ data) => {
        const len = Buffer.alloc(4);
        len.writeUInt32BE(data.length);
        const body = Buffer.concat([Buffer.from(name, 'latin1'), data]);
        const sum = Buffer.alloc(4);
        sum.writeUInt32BE(crc(body));
        return Buffer.concat([len, body, sum]);
    };
    const size = 64;
    const ihdr = Buffer.alloc(13);
    ihdr.writeUInt32BE(size, 0);
    ihdr.writeUInt32BE(size, 4);
    ihdr[8] = 8;
    ihdr[9] = 2;
    const row = Buffer.concat([Buffer.from([0]), Buffer.from(Array.from({ length: size }, () => [r, g, b]).flat())]);
    const raw = Buffer.concat(Array.from({ length: size }, () => row));
    return Buffer.concat([
        Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
        chunk('IHDR', ihdr),
        chunk('IDAT', zlib.deflateSync(raw)),
        chunk('IEND', Buffer.alloc(0)),
    ]);
}

/**
 * @param {import('@playwright/test').Page} page
 * @param {string} name
 */
async function createCharacter(page, name) {
    const image = solidPng(120, 80, 200);
    return page.evaluate(async ({ name, image }) => {
        // @ts-ignore
        const headers = stTest.context().getRequestHeaders({ omitContentType: true });
        const form = new FormData();
        form.set('ch_name', name);
        form.set('first_mes', 'Hello.');
        form.set('avatar', new Blob([Uint8Array.from(atob(image), c => c.charCodeAt(0))], { type: 'image/png' }), 'avatar.png');
        const response = await fetch('/api/characters/create', { method: 'POST', headers, body: form });
        if (!response.ok) throw new Error(`create failed: ${response.status}`);
        return (await response.text()).trim();
    }, { name, image: image.toString('base64') });
}

/**
 * @param {import('@playwright/test').Page} page
 */
function thumbnailResponses(page) {
    /** @type {{ path: string, status: number }[]} */
    const seen = [];
    page.on('response', response => {
        const path = new URL(response.url()).pathname;
        if (path.startsWith('/thumbnail')) seen.push({ path, status: response.status() });
    });
    return seen;
}

test.describe('thumbnails', () => {
    test.beforeEach(testSetup.awaitST);

    test('loads each character list avatar from the server-sent URL', async ({ page }) => {
        const seen = thumbnailResponses(page);
        const avatar = await createCharacter(page, '!Thumb');
        await page.evaluate(async () => {
            // @ts-ignore
            await stTest.context().getCharacters();
        });
        const thumbnail = await page.evaluate(async (avatar) => {
            // @ts-ignore
            const headers = stTest.context().getRequestHeaders();
            return (await (await fetch('/api/characters/get', { method: 'POST', headers, body: JSON.stringify({ avatar_url: avatar }) })).json()).thumbnail;
        }, avatar);
        expect(thumbnail).toMatch(STILL);
        await openCharacterManagementDrawer(page);
        const img = page.locator(`#rm_print_characters_block img[src="${thumbnail}"]`).first();
        await expect(img).toBeVisible();
        const box = await img.boundingBox();
        await expect.poll(() => img.evaluate(el => /** @type {HTMLImageElement} */ (el).complete && /** @type {HTMLImageElement} */ (el).naturalWidth)).toBe(120);
        expect(await img.boundingBox()).toEqual(box);
        expect(seen.filter(r => r.path === thumbnail)).toEqual([{ path: thumbnail, status: 200 }]);
        expect(seen.filter(r => r.status >= 300 && r.status < 400)).toEqual([]);
    });

    test('updates a replaced avatar everywhere without a reload', async ({ page }) => {
        const avatar = await createCharacter(page, 'Replace');
        await openCharacterManagementDrawer(page);
        await page.evaluate(async (avatar) => {
            // @ts-ignore
            await stTest.context().getCharacters();
            const { selectCharacterByAvatar } = await import('/script.js');
            await selectCharacterByAvatar(avatar);
        }, avatar);
        await expect(page.locator('#avatar_url_pole')).toHaveValue(avatar, { timeout: 10000 });
        const before = await page.evaluate(async (avatar) => (await import('/script.js')).characterThumbnail(avatar), avatar);
        const imageCount = await page.locator(`img[src="${before}"]`).count();
        expect(imageCount).toBeGreaterThan(0);

        await page.locator('#add_avatar_button').setInputFiles({ name: 'new.png', mimeType: 'image/png', buffer: solidPng(10, 200, 30) });
        await expect(page.locator('dialog.popup[open]')).toHaveCount(0);

        await expect.poll(() => page.evaluate(async (avatar) => (await import('/script.js')).characterThumbnail(avatar), avatar)).not.toBe(before);
        const after = await page.evaluate(async (avatar) => (await import('/script.js')).characterThumbnail(avatar), avatar);
        expect(after).toMatch(STILL);
        expect(after).toMatch(/\.full\.webp$/);
        await expect(page.locator(`img[src="${before}"]`)).toHaveCount(0);
        await expect(page.locator(`img[src="${after}"]`)).toHaveCount(imageCount);
        await expect(page.locator('#avatar_load_preview')).toHaveAttribute('src', after);
    });

    test('updates a recropped avatar everywhere without a reload', async ({ page }) => {
        const avatar = await createCharacter(page, 'Recrop');
        await openCharacter(page, avatar);
        const thumbnail = () => page.evaluate(async (avatar) => (await import('/script.js')).characterThumbnail(avatar), avatar);
        const uploadedBefore = await thumbnail();
        await page.locator('#add_avatar_button').setInputFiles({ name: 'same.png', mimeType: 'image/png', buffer: solidPng(200, 100, 30) });
        await expect.poll(thumbnail).not.toBe(uploadedBefore);
        const uploaded = await thumbnail();
        expect(uploaded).toMatch(/\.full\.webp$/);
        const recrop = async (/** @type {{ x: number, y: number, width: number, height: number } | null} */ crop) => {
            const before = await thumbnail();
            await page.locator('#avatar_crop_button').click();
            await chooseCrop(page, crop);
            await expect.poll(thumbnail).not.toBe(before);
            return thumbnail();
        };
        const first = await recrop({ x: 0, y: 0, width: 20, height: 30 });
        expect(first).toMatch(/\.0-0-20-30\.webp$/);
        await expect.poll(() => page.locator(`img[src="${first}"]`).count()).toBeGreaterThan(0);
        const found = await page.locator(`img[src="${first}"]`).count();
        const second = await recrop({ x: 40, y: 30, width: 20, height: 30 });
        expect(second).toMatch(/\.40-30-20-30\.webp$/);
        await expect(page.locator(`img[src="${first}"]`)).toHaveCount(0);
        await expect(page.locator(`img[src="${second}"]`)).toHaveCount(found);
        expect((await page.request.get(second)).status()).toBe(200);
        const cleared = await recrop(null);
        expect(cleared).toBe(uploaded);
    });

    test('removes an avatar after confirming, everywhere and in other tabs', async ({ page }) => {
        const avatar = await createCharacter(page, 'Removed');
        const id = await page.evaluate(async (avatar) => {
            // @ts-ignore
            const ctx = stTest.context();
            const response = await fetch('/api/groups/create', { method: 'POST', headers: ctx.getRequestHeaders(), body: JSON.stringify({ name: 'Removed group', members: [avatar] }) });
            return String((await response.json()).id);
        }, avatar);
        await openCharacter(page, avatar);
        const thumbnail = (/** @type {import('@playwright/test').Page} */ tab) => tab.evaluate(async (avatar) => (await import('/script.js')).characterThumbnail(avatar), avatar);
        const collage = (/** @type {import('@playwright/test').Page} */ tab) => tab.evaluate(async (id) => {
            const { groupsStore } = await import('/scripts/group-store.js');
            const { getGroupAvatarView } = await import('/scripts/group-chats.js');
            return getGroupAvatarView(groupsStore.get(id)).images[0];
        }, id);
        const before = await thumbnail(page);
        expect(before).toMatch(STILL);
        const remove = page.locator('#avatar_remove_button');
        await expect(remove).toBeVisible();

        const other = await page.context().newPage();
        await testSetup.awaitST({ page: other });
        await other.evaluate(async (id) => {
            const { openGroupById } = await import('/scripts/group-chats.js');
            await openGroupById(id);
        }, id);
        await expect.poll(() => collage(other)).toBe(before);

        await remove.click();
        await page.locator('dialog.popup[open] .popup-button-cancel').click();
        expect(await thumbnail(page)).toBe(before);

        await remove.click();
        await page.locator('dialog.popup[open] .popup-button-ok').click();
        await expect.poll(() => thumbnail(page)).toBe('img/ai4.png');
        await expect(page.locator('#avatar_load_preview')).toHaveAttribute('src', 'img/ai4.png');
        await expect(page.locator(`img[src="${before}"]`)).toHaveCount(0);
        await expect(remove).toBeHidden();
        await expect.poll(() => thumbnail(other), { timeout: 10000 }).toBe('img/ai4.png');
        await expect.poll(() => collage(other), { timeout: 10000 }).toBe('img/ai4.png');
        await other.close();
    });

});
