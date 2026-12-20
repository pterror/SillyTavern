import { assignedTag, chooseIn, chooseTag, listedTagIds, openTagManager, pickTag, retype, tagDetail, tagRow, tagsField } from './tag-manager-utils.js';
import { test, expect } from './fixtures.js';
import { testSetup, openCharactersPage, createCharacterWithInfoOpen } from './frontent-test-utils.js';

/** @param {import('@playwright/test').Page} page */
async function loadApp(page) {
    await testSetup.awaitST({ page });
    await page.evaluate(() => {
        window['__appReady'] = false;
        const { eventSource, eventTypes } = window['stTest'].context();
        eventSource.once(eventTypes.APP_READY, () => { window['__appReady'] = true; });
    });
    await page.waitForFunction(() => window['__appReady'], null, { timeout: 60000 });
}

/**
 * @param {import('@playwright/test').Page} page
 * @param {string} path
 * @param {object} [body]
 */
async function api(page, path, body = {}) {
    return page.evaluate(async ({ path, body }) => {
        const headers = window['stTest'].context().getRequestHeaders();
        const response = await fetch(path, { method: 'POST', headers, body: JSON.stringify(body) });
        if (!response.ok) throw new Error(`${path} -> ${response.status}`);
        return response.json();
    }, { path, body });
}

/**
 * @param {import('@playwright/test').Browser} browser
 * @param {{ id: string, name?: string }[]} tags
 */
async function createTags(browser, tags) {
    const setupContext = await browser.newContext();
    try {
        const setup = await setupContext.newPage();
        await loadApp(setup);
        for (const { id, name = id } of tags) {
            await api(setup, '/api/tags/create', {
                tag: {
                    id, name, folder_type: 'NONE', filter_state: 'UNDEFINED', sort_order: 1000,
                    is_hidden_on_character_card: false, create_date: Date.now(),
                },
            });
        }
    } finally {
        await setupContext.close();
    }
}

/**
 * @param {import('@playwright/test').Page} page
 * @param {string} id
 * @returns {Promise<Record<string, any> | null>}
 */
async function storedTag(page, id) {
    const { tags } = await api(page, '/api/tags/by-ids', { ids: [id] });
    return tags[0] ?? null;
}

/**
 * @param {import('@playwright/test').Page} page
 * @param {string} id
 * @returns {Promise<Record<string, any> | null>}
 */
function pageTag(page, id) {
    return page.evaluate(async id => {
        const tag = (await import('/scripts/tags.js')).tagsStore.getAll().find(tag => tag.id === id);
        return tag ? { ...tag } : null;
    }, id);
}

/** @param {import('@playwright/test').Page} page */
async function openTagManagement(page) {
    await openCharactersPage(page);
    await openTagManager(page);
}

/**
 * @param {import('@playwright/test').Page} page
 * @param {string} path
 * @returns {string[]}
 */
function recordRequests(page, path) {
    /** @type {string[]} */
    const bodies = [];
    page.on('request', request => {
        if (new URL(request.url()).pathname === path) bodies.push(request.postData());
    });
    return bodies;
}

/**
 * @param {import('@playwright/test').Page} page
 * @param {string} name
 * @returns {Promise<string>}
 */
async function openNewCharacter(page, name) {
    const avatar = await createCharacterWithInfoOpen(page, name);
    await tagsField(page).waitFor({ state: 'visible', timeout: 10000 });
    return avatar;
}

/**
 * @param {import('@playwright/test').Page} page
 * @param {string} tagName
 */
async function pickInTagInput(page, tagName) {
    await pickTag(tagsField(page), tagName);
}

/**
 * @param {import('@playwright/test').Page} page
 * @param {string} avatar
 * @returns {Promise<string[]>}
 */
function pageCharacterTagIds(page, avatar) {
    return page.evaluate(avatar => {
        const character = window['stTest'].context().characters.find(c => c.avatar === avatar);
        return [...(character.tag_ids ?? [])];
    }, avatar);
}

/**
 * @param {import('@playwright/test').Page} page
 * @param {string} avatar
 * @returns {Promise<string[]>}
 */
async function storedCharacterTagIds(page, avatar) {
    return (await api(page, '/api/tags/for', { ids: [avatar] }))[avatar];
}

const FAIL = { status: 500, body: '{}' };

test.describe('tag manager and character tag edits', () => {
    test.setTimeout(180000);

    test('lists a new tag only after /api/tags/create succeeds', async ({ page }) => {
        await loadApp(page);
        await openTagManagement(page);
        // The list can open before its first page of rows draws.
        await expect.poll(async () => (await listedTagIds(page)).length).not.toBe(0);
        const rowsBefore = (await listedTagIds(page)).length;
        const tagsBefore = await page.evaluate(async () => (await import('/scripts/tags.js')).tagsStore.getAll().length);

        await page.route('**/api/tags/create', route => route.fulfill(FAIL));
        await page.getByRole('button', { name: 'New tag', exact: true }).click();
        await expect(page.locator('.toast-error', { hasText: 'Tags could not be created' })).toBeVisible();
        expect((await listedTagIds(page)).length).toBe(rowsBefore);
        expect(await page.evaluate(async () => (await import('/scripts/tags.js')).tagsStore.getAll().length)).toBe(tagsBefore);
        await page.unroute('**/api/tags/create');

        const creates = recordRequests(page, '/api/tags/create');
        await page.getByRole('button', { name: 'New tag', exact: true }).click();
        await expect.poll(async () => (await listedTagIds(page)).length).toBe(rowsBefore + 1);
        expect(creates).toHaveLength(1);
        const { id, name } = JSON.parse(creates[0]).tag;
        await expect(tagRow(page, id).locator('[data-part=title]')).toHaveText(name);
        await expect(tagDetail(page, name).getByRole('textbox', { name: 'Name', exact: true })).toHaveValue(name);
        expect(await storedTag(page, id)).toEqual(expect.objectContaining({ name }));
        expect(await pageTag(page, id)).toEqual(expect.objectContaining({ name }));
    });

    test('says at its field that a rename failed, and renames once the server takes it', async ({ browser, page }) => {
        const id = 'edit-rename-failed';
        await createTags(browser, [{ id }]);
        await loadApp(page);
        await openTagManagement(page);
        await chooseTag(page, id);
        const name = tagDetail(page, id).getByRole('textbox', { name: 'Name', exact: true });

        await page.route('**/api/tags/edit', route => route.fulfill(FAIL));
        await retype(name, `${id}-typed`);
        await name.press('Enter');
        await expect(page.locator('.toast-error', { hasText: 'It was not renamed' })).toBeVisible();
        await expect(page.getByRole('alert').filter({ hasText: 'Not renamed. Check the server connection and try again.' })).toBeVisible();
        await expect(name).toHaveValue(id);
        expect((await pageTag(page, id)).name).toBe(id);
        await page.unroute('**/api/tags/edit');
        expect((await storedTag(page, id)).name).toBe(id);

        await retype(name, `${id}-typed`);
        await name.press('Enter');
        await expect.poll(() => storedTag(page, id).then(tag => tag.name)).toBe(`${id}-typed`);
        await expect.poll(() => pageTag(page, id).then(tag => tag.name)).toBe(`${id}-typed`);
        await expect(tagRow(page, id).locator('[data-part=title]')).toHaveText(`${id}-typed`);
    });

    test('reverts and reports a failed folder change', async ({ browser, page }) => {
        const id = 'edit-folder';
        await createTags(browser, [{ id }]);
        await loadApp(page);
        await openTagManagement(page);
        await chooseTag(page, id);
        const detail = tagDetail(page, id);
        const folder = detail.getByRole('combobox', { name: 'Folder', exact: true });
        await expect(folder).toHaveText(/Not a folder/);

        await page.route('**/api/tags/edit', route => route.fulfill(FAIL));
        await chooseIn(detail, 'Folder', 'Open folder');
        await expect(page.locator('.toast-error', { hasText: 'Its folder type was not changed' })).toBeVisible();
        await expect(folder).toHaveText(/Not a folder/);
        expect((await pageTag(page, id)).folder_type).toBe('NONE');
        await page.unroute('**/api/tags/edit');
        expect((await storedTag(page, id)).folder_type).toBe('NONE');

        await chooseIn(detail, 'Folder', 'Open folder');
        await expect.poll(() => storedTag(page, id).then(tag => tag.folder_type)).toBe('OPEN');
        await expect.poll(() => pageTag(page, id).then(tag => tag.folder_type)).toBe('OPEN');
        await expect(tagRow(page, id)).toContainText('Open folder');
    });

    test('reverts a failed /api/tags/assign or /api/tags/unassign', async ({ browser, page }) => {
        const id = 'edit-assign';
        await createTags(browser, [{ id }]);
        await loadApp(page);
        const avatar = await openNewCharacter(page, 'TagEditsShowServerState');
        const pill = assignedTag(page.locator('#tags_div'), id);

        await page.route('**/api/tags/assign', route => route.fulfill(FAIL));
        await pickInTagInput(page, id);
        await expect(page.locator('.toast-error', { hasText: `'${id}' was not added to TagEditsShowServerState` })).toBeVisible();
        await expect(pill).toHaveCount(0);
        expect(await pageCharacterTagIds(page, avatar)).toEqual([]);
        await page.unroute('**/api/tags/assign');
        expect(await storedCharacterTagIds(page, avatar)).toEqual([]);

        const assigned = page.waitForResponse(response => response.url().endsWith('/api/tags/assign'));
        await pickInTagInput(page, id);
        await assigned;
        await expect(pill).toHaveCount(1);
        expect(await storedCharacterTagIds(page, avatar)).toEqual([id]);

        await page.route('**/api/tags/unassign', route => route.fulfill(FAIL));
        await pill.click();
        await expect(page.locator('.toast-error', { hasText: `'${id}' was not removed from TagEditsShowServerState` })).toBeVisible();
        await expect(pill).toHaveCount(1);
        expect(await pageCharacterTagIds(page, avatar)).toEqual([id]);
        await page.unroute('**/api/tags/unassign');
        expect(await storedCharacterTagIds(page, avatar)).toEqual([id]);
    });

    test('assigns a new tag typed among the character tags only after /api/tags/create succeeds', async ({ page }) => {
        const tagName = 'edit-input-new';
        await loadApp(page);
        const avatar = await openNewCharacter(page, 'TagEditsShowServerStateNew');
        const assigns = recordRequests(page, '/api/tags/assign');

        await page.route('**/api/tags/create', route => route.fulfill(FAIL));
        await pickInTagInput(page, tagName);
        await expect(page.locator('.toast-error', { hasText: 'Tags could not be created' })).toBeVisible();
        await expect(page.locator('#tags_div [data-part=chip]')).toHaveCount(0);
        expect(await pageCharacterTagIds(page, avatar)).toEqual([]);
        expect(await page.evaluate(async name => (await import('/scripts/tags.js')).tagsStore.getAll().some(tag => tag.name === name), tagName)).toBe(false);
        expect(assigns).toEqual([]);
        await page.unroute('**/api/tags/create');

        const assigned = page.waitForResponse(response => response.url().endsWith('/api/tags/assign'));
        await pickInTagInput(page, tagName);
        await assigned;
        const id = await page.evaluate(async name => (await import('/scripts/tags.js')).tagsStore.getAll().find(tag => tag.name === name).id, tagName);
        await expect(assignedTag(page.locator('#tags_div'), tagName)).toHaveCount(1);
        expect(await storedCharacterTagIds(page, avatar)).toEqual([id]);
        expect((await storedTag(page, id)).name).toBe(tagName);
    });
});
