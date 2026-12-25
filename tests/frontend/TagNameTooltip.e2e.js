import { test, expect } from './fixtures.js';
import { testSetup, openCharactersPage } from './frontent-test-utils.js';

test('.tag title: shows a truncated tag name in full on hover', async ({ page }) => {
    await testSetup.awaitST({ page });
    const long = 'A tag with a very long name that cannot fit in the row';
    const short = 'short';
    await page.evaluate(async ({ long, short }) => {
        const { getRequestHeaders } = await import('./script.js');
        const post = (url, body) => fetch(url, { method: 'POST', headers: getRequestHeaders(), body: JSON.stringify(body) });
        const form = new FormData();
        form.append('ch_name', 'Tooltip');
        const headers = getRequestHeaders();
        delete headers['Content-Type'];
        const { character } = await (await fetch('/api/characters/create', { method: 'POST', headers, body: form })).json();
        for (const [id, name] of [[`${short}-id`, short], [`${short}-long`, long]]) {
            await post('/api/tags/create', { tag: { id, name, folder_type: 'NONE', is_hidden_on_character_card: false, create_date: 1 } });
            await post('/api/tags/assign', { id: character, tagId: id });
        }
    }, { long, short });
    await openCharactersPage(page);
    await page.evaluate(async (short) => {
        const { charactersPageList } = await import('./scripts/characters-page.js');
        const { FILTER_TYPES } = await import('./scripts/filters.js');
        charactersPageList().filter.setFilterData(FILTER_TYPES.TAG, { selected: [`${short}-id`], excluded: [] });
    }, short);
    const row = page.locator('.characters-page-rows .character_select').first();
    const longTag = row.locator(`.tag[id="${short}-long"]`);
    const shortTag = row.locator(`.tag[id="${short}-id"]`);
    await expect(longTag).toBeVisible({ timeout: 15000 });
    expect(await longTag.locator('.tag_name').evaluate(el => el.scrollWidth > el.clientWidth)).toBe(true);
    await longTag.hover();
    await expect(longTag).toHaveAttribute('title', long);
    await shortTag.hover();
    expect(await shortTag.getAttribute('title')).toBeNull();
});
