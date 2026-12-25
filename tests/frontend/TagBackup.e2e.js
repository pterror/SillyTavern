import { openTagManager } from './tag-manager-utils.js';
import fs from 'node:fs';
import { test, expect } from './fixtures.js';
import { storedCharacter, testSetup, openCharactersPage } from './frontent-test-utils.js';

if (process.env.PLAYWRIGHT_CHROME_PATH) {
    test.use({ launchOptions: { executablePath: process.env.PLAYWRIGHT_CHROME_PATH } });
}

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
 * @param {import('@playwright/test').Page} page
 * @param {string} name
 * @returns {Promise<string>}
 */
async function createUncachedCharacter(page, name) {
    return page.evaluate(async (name) => {
        const { getRequestHeaders } = await import('./script.js');
        const form = new FormData();
        form.set('ch_name', name);
        const response = await fetch('/api/characters/create', { method: 'POST', headers: getRequestHeaders({ omitContentType: true }), body: form });
        if (!response.ok) throw new Error(`create failed: ${response.status}`);
        return (await response.json()).character;
    }, name);
}

test('Save to a file: includes uncached characters and tags', async ({ page }) => {
    await loadApp(page);
    await page.route('**/api/characters/changes', route => route.fulfill({ status: 500 }));
    await page.route('**/api/tags/changes', route => route.fulfill({ status: 500 }));
    const avatar = await createUncachedCharacter(page, 'TagBackupUncached');
    const tagId = 'backup-uncached';
    await api(page, '/api/tags/create', { tag: { id: tagId, name: 'Backup', folder_type: 'NONE', is_hidden_on_character_card: false, create_date: 1 } });
    await api(page, '/api/tags/assign', { id: avatar, tagId });

    await openCharactersPage(page);
    await openTagManager(page);
    const downloaded = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Save to a file', exact: true }).click();
    const download = await downloaded;
    const backup = JSON.parse(fs.readFileSync(await download.path(), 'utf8'));

    expect(backup.tags.map(tag => tag.id)).toContain(tagId);
    expect(backup.tag_map[(await storedCharacter(page, avatar)).avatar]).toEqual([tagId]);
});

test('Save to a file: shows an error toast and downloads nothing on a 500', async ({ page }) => {
    await loadApp(page);
    await page.route('**/api/tags/backup', route => route.fulfill({ status: 500 }));
    let downloads = 0;
    page.on('download', () => { downloads++; });

    await openCharactersPage(page);
    await openTagManager(page);
    await page.getByRole('button', { name: 'Save to a file', exact: true }).click();
    await expect(page.locator('.toast-error', { hasText: 'The tag backup could not be made.' })).toBeVisible();
    expect(downloads).toBe(0);
});
