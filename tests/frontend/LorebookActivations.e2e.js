import { test, expect } from './fixtures.js';
import { betweenConnection } from './connection.js';
import { testSetup, openCharactersPage } from './frontent-test-utils.js';
import { makeWorld, worldsPane } from './worlds.js';

if (process.env.PLAYWRIGHT_CHROME_PATH) {
    test.use({ launchOptions: { executablePath: process.env.PLAYWRIGHT_CHROME_PATH } });
}

/**
 * @param {import('@playwright/test').Page} page
 * @param {string} avatar
 */
async function openCharacter(page, avatar) {
    await openCharactersPage(page);
    await page.evaluate(async (avatar) => {
        // @ts-ignore
        await stTest.context().getCharacters();
        const { selectCharacterByAvatar } = await import('/script.js');
        await selectCharacterByAvatar(avatar);
    }, avatar);
    await expect(page.locator('#avatar_url_pole')).toHaveValue(avatar, { timeout: 10000 });
}

test('character_book entry: opens from View/Edit Embedded Lore, never showing the book open before', async ({ page }) => {
    test.setTimeout(120000);
    const between = await betweenConnection(page);
    await testSetup.awaitST({ page });
    const avatar = await page.evaluate(async () => {
        const { getRequestHeaders } = await import('/scripts/request-headers.js');
        const name = 'Embedded';
        const form = new FormData();
        form.set('ch_name', name);
        form.set('first_mes', 'Welcome in.');
        form.set('json_data', JSON.stringify({ spec: 'chara_card_v2', spec_version: '2.0', data: {
            name, first_mes: 'Welcome in.', extensions: {},
            character_book: { name: 'Inner book', extensions: {}, entries: [
                { id: 7, keys: ['glowstone'], comment: 'Embedded lantern', content: 'The embedded lantern never goes out.', enabled: true, insertion_order: 0, extensions: {} },
            ] },
        } }));
        const response = await fetch('/api/characters/create', { method: 'POST', headers: getRequestHeaders({ omitContentType: true }), body: form });
        if (!response.ok) throw new Error(`create failed: ${response.status}`);
        return response.text();
    });
    await openCharacter(page, avatar);
    // The embedded-book command must work before worldbuilding has ever mounted.
    await page.locator('#char-management-dropdown').selectOption({ label: 'View/Edit Embedded Lore' });
    await expect(worldsPane(page)).toBeVisible();
    await expect(worldsPane(page).locator('.wb-card-name')).toContainText('Embedded lantern');
    // Open another book in the worldbuilding tab, which a stale view would keep showing.
    await makeWorld(page, 'Previous', { 0: { uid: 0, key: ['lantern'], keysecondary: [], comment: 'Wrong lorebook entry', content: 'The lantern never goes out.' } });
    await openCharacter(page, avatar);
    let releaseOpening = () => {};
    const release = new Promise(resolve => { releaseOpening = () => resolve(undefined); });
    let openingRequested = () => {};
    const requested = new Promise(resolve => { openingRequested = () => resolve(undefined); });
    between.onAction = action => {
        if (action.type !== 'worldbuilding.navigate' || action.payload.to.kind !== 'character') return;
        openingRequested();
        return release;
    };
    try {
        await page.locator('#char-management-dropdown').selectOption({ label: 'View/Edit Embedded Lore' });
        await requested;
        // While the navigate response is held, the previous book must stay hidden.
        await expect(worldsPane(page)).toBeAttached();
        await expect(worldsPane(page).locator('.wb-card-name', { hasText: 'Wrong lorebook entry' })).toBeHidden();
        releaseOpening();
        await expect(worldsPane(page).locator('.wb-card-name')).toHaveText('Embedded lantern');
    } finally {
        releaseOpening();
    }
});
