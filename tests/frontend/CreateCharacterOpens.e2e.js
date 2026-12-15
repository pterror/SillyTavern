import { test, expect } from './fixtures.js';
import { testSetup, openCharacterManagementDrawer } from './frontent-test-utils.js';

/** @param {import('@playwright/test').Page} page */
const chatTab = page => page.locator('#tab_strip .tab-strip > [role=tab]').first();

test('opens a created character without searching the list', async ({ page }) => {
    await testSetup.awaitST({ page });
    const name = 'Opened';
    await openCharacterManagementDrawer(page);
    await page.locator('#rm_button_create').click();
    await expect(page.locator('#form_create')).toHaveAttribute('actiontype', 'createcharacter');
    await page.locator('#character_name_pole').fill(name);

    /** @type {string[]} */
    const listRequests = [];
    page.on('request', request => {
        const path = new URL(request.url()).pathname;
        if (path === '/api/characters/query') listRequests.push(request.postData() ?? '');
    });
    const createResponse = page.waitForResponse(response => new URL(response.url()).pathname === '/api/characters/create');
    // @ts-ignore
    await page.evaluate(() => $('#create_button').click());
    const avatar = await (await createResponse).text();
    await expect(page.locator('#form_create')).toHaveAttribute('actiontype', 'editcharacter');
    await expect(page.locator('#avatar_url_pole')).toHaveValue(avatar);
    // @ts-ignore
    await expect.poll(() => page.evaluate(() => stTest.context().name2)).toBe(name);
    await expect(chatTab(page)).toHaveAttribute('aria-selected', 'true');
    await expect(chatTab(page)).toContainText(name);
    await expect(page.locator('#toast-container .toast', { hasText: 'Character Created' })).toHaveCount(0);
    expect(listRequests.filter(body => /"(?:pageSize|limit|perPage)"\s*:\s*1000\b/.test(body))).toEqual([]);
});
