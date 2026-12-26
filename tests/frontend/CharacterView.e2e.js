import { test, expect } from './fixtures.js';
import { createTag, openCharactersPage, setList, storedListSetting, testSetup } from './frontent-test-utils.js';

if (process.env.PLAYWRIGHT_CHROME_PATH) {
    test.use({ launchOptions: { executablePath: process.env.PLAYWRIGHT_CHROME_PATH } });
}

async function awaitAppReady(page) {
    await page.evaluate(() => new Promise(resolve => {
        const { eventSource, eventTypes } = window['stTest'].context();
        eventSource.once(eventTypes.APP_READY, resolve);
    }));
}

/**
 * What the server lists for the Characters page.
 * @param {import('@playwright/test').Page} page
 */
async function lastQuery(page) {
    const stored = async (/** @type {string} */ key) => await storedListSetting(page, key) ?? undefined;
    const tags = await stored('tag_filters');
    const favorites = { SELECTED: true, EXCLUDED: false }[tags?.favorites];
    const ranges = await stored('ranges');
    const order = await stored('sort_order');
    return {
        filter: {
            search: await stored('search'),
            tags: { include: tags?.selected ?? [], exclude: tags?.excluded ?? [], mode: await stored('tag_mode') ?? 'and' },
            ...(favorites === undefined ? {} : { fav: favorites }),
            ...(ranges === undefined ? {} : { ranges }),
        },
        sort: { field: order === 'random' ? 'random' : await stored('sort_field'), order, seed: await stored('random_seed') },
    };
}

test.describe('character view', () => {
    test.beforeEach(async ({ page }) => {
        await testSetup.awaitST({ page });
        await awaitAppReady(page);
        await openCharactersPage(page);
    });

    test.describe('pills', () => {
        /** @param {import('@playwright/test').Page} page */
        async function openSearch(page) {
            if (!(await page.locator('.characters-page [id$="-character_search_bar"]').isVisible())) await page.locator('.characters-page [data-action="search"]').click();
        }

        test('makes a pill from field:value and a space', async ({ page }) => {
            await openSearch(page);
            await page.locator('.characters-page [id$="-character_search_bar"]').pressSequentially('by:alice -tag:horror castle');

            await expect(page.locator('.characters-page [id$=-character_search_pills] .search_pill[data-field]')).toHaveCount(2);
            await expect(page.locator('.characters-page [id$=-character_search_pills] .search_pill[data-field="creator"]')).toHaveAttribute('data-op', 'contains');
            await expect(page.locator('.characters-page [id$=-character_search_pills] .search_pill[data-field="tag"]')).toHaveAttribute('data-op', 'not_contains');
            await expect(page.locator('.characters-page [id$="-character_search_bar"]')).toHaveValue('castle');
            await expect.poll(async () => (await lastQuery(page))?.filter?.search).toBe('creator:alice -tag:horror castle');
        });

        test('edits pill parts in place', async ({ page }) => {
            await openSearch(page);
            await page.locator('.characters-page [id$="-character_search_bar"]').pressSequentially('name:bob ');
            const pill = page.locator('.characters-page [id$=-character_search_pills] .search_pill[data-field]');

            await pill.locator('.view_pill_op').click();
            await expect.poll(async () => (await lastQuery(page))?.filter?.search).toBe('-name:bob');

            await pill.locator('.search_pill_label').click();
            await page.locator('.view_pill_popover input').fill('creat');
            await page.locator('.view_pill_field_option[data-field="creator"]').click();
            await expect.poll(async () => (await lastQuery(page))?.filter?.search).toBe('-creator:bob');

            await pill.locator('.search_pill_value').click();
            await page.locator('.view_pill_value_input').fill('carol');
            await page.locator('.view_pill_value_input').press('Enter');
            await expect.poll(async () => (await lastQuery(page))?.filter?.search).toBe('-creator:carol');
        });

        test('adds a pill from the field list', async ({ page }) => {
            await openSearch(page);
            await page.locator('.view_pill_add').click();
            await page.locator('.view_pill_field_option[data-field="scenario"]').click();
            await page.locator('.view_pill_value_input').fill('rain');
            await page.locator('.view_pill_value_input').press('Enter');
            await expect.poll(async () => (await lastQuery(page))?.filter?.search).toBe('scenario:rain');

            await page.locator('.view_pill_add').click();
            await page.locator('.view_pill_field_option[data-field="name"]').click();
            await page.locator('.view_pill_value_input').press('Escape');
            await expect(page.locator('.characters-page [id$=-character_search_pills] .search_pill[data-field]')).toHaveCount(1);
            await expect(page.locator('.characters-page')).toBeVisible();
        });

        /**
         * @param {import('@playwright/test').Page} page
         * @param {string[]} names
         */
        async function makeTags(page, names) {
            const ids = [];
            for (const name of names) ids.push(await createTag(page, `viewpill-${name}`));
            return ids;
        }

        test('adds a @tag pill for a tag', async ({ page }) => {
            const [moon] = await makeTags(page, ['moon']);
            await openSearch(page);
            await page.locator('.view_pill_add').click();
            await page.locator('.view_pill_field_option[data-field="@tag"]').click();
            await page.locator('.view_pill_popover input').fill('viewpill-moon');
            await page.locator(`.view_pill_field_option[data-tag-id="${moon}"]`).click();

            await expect.poll(async () => (await lastQuery(page))?.filter?.tags).toMatchObject({ include: [moon], exclude: [], mode: 'and' });
            await expect(page.locator(`.characters-page [id$=-character_search_pills] .view_tag_pill[data-tag-id="${moon}"] .search_pill_value`)).toHaveText('viewpill-moon');
        });

        test('.view_pill_joiner switches tag pills from and to or', async ({ page }) => {
            const [sun, sea] = await makeTags(page, ['sun', 'sea']);
            await setList(page, { tags: { include: [sun, sea] } });
            await expect.poll(async () => (await lastQuery(page))?.filter?.tags).toMatchObject({ include: [sun, sea], mode: 'and' });

            await openSearch(page);
            await page.locator('.characters-page [id$=-character_search_pills] .view_pill_joiner').click();
            await expect.poll(async () => (await lastQuery(page))?.filter?.tags?.mode).toBe('or');
            await expect(page.locator('.characters-page [id$=-character_search_pills] .view_pill_joiner')).toHaveText('or');

            await page.locator(`.characters-page [id$=-character_search_pills] .view_tag_pill[data-tag-id="${sea}"] .view_pill_op`).click();
            await expect.poll(async () => (await lastQuery(page))?.filter?.tags).toMatchObject({ include: [sun], exclude: [sea] });
            await expect(page.locator(`.characters-page [id$=-character_search_pills] .view_tag_pill[data-tag-id="${sea}"]`)).toHaveAttribute('data-op', 'not_has');
        });

        test('shows a chosen tag as a .view_tag_pill', async ({ page }) => {
            const [star] = await makeTags(page, ['star']);
            await openSearch(page);
            await setList(page, { tags: { include: [star] } });

            await expect(page.locator(`.characters-page [id$=-character_search_pills] .view_tag_pill[data-tag-id="${star}"] .search_pill_value`)).toHaveText('viewpill-star');
        });

        test('adds a @fav pill that toggles to EXCLUDED', async ({ page }) => {
            await openSearch(page);
            await page.locator('.view_pill_add').click();
            await page.locator('.view_pill_field_option[data-field="@fav"]').click();
            await expect.poll(async () => (await lastQuery(page))?.filter?.fav).toBe(true);

            await page.locator('.characters-page [id$=-character_search_pills] .view_fav_pill .search_pill_value').click();
            await expect.poll(async () => (await lastQuery(page))?.filter?.fav).toBe(false);

            await page.locator('.characters-page [id$=-character_search_pills] .view_fav_pill .search_pill_remove').click();
            await expect.poll(async () => 'fav' in ((await lastQuery(page))?.filter ?? {})).toBe(false);
        });

        test('adds a @range:create_date pill', async ({ page }) => {
            await openSearch(page);
            await page.locator('.view_pill_add').click();
            await page.locator('.view_pill_field_option[data-field="@range:create_date"]').click();
            await page.locator('.view_range_editor input[data-end="min"]').fill('2024-03-05');
            await page.locator('.view_range_editor input[data-end="min"]').press('Enter');

            const startOfDay = await page.evaluate(() => new Date(2024, 2, 5).getTime());
            await expect.poll(async () => (await lastQuery(page))?.filter?.ranges).toEqual({ create_date: { min: startOfDay } });
            await expect(page.locator('.characters-page [id$=-character_search_pills] .view_range_pill[data-range="create_date"] .search_pill_value')).toContainText('on or after');

            await page.locator('.characters-page [id$=-character_search_pills] .view_range_pill .search_pill_value').click();
            await page.locator('.view_range_editor input[data-end="max"]').fill('2024-03-07');
            await page.locator('.view_range_editor .menu_button').click();
            const endOfDay = await page.evaluate(() => new Date(2024, 2, 7, 23, 59, 59, 999).getTime());
            await expect.poll(async () => (await lastQuery(page))?.filter?.ranges).toEqual({ create_date: { min: startOfDay, max: endOfDay } });
            await expect(page.locator('.characters-page [id$=-character_search_pills] .view_range_pill .search_pill_value')).toContainText('between');

            await page.locator('.characters-page [id$=-character_search_pills] .view_range_pill .search_pill_remove').click();
            await expect.poll(async () => 'ranges' in ((await lastQuery(page))?.filter ?? {})).toBe(false);
        });

        test('@range:chat_size sends KiB as bytes and persists over reload', async ({ page }) => {
            await openSearch(page);
            await page.locator('.view_pill_add').click();
            await page.locator('.view_pill_field_option[data-field="@range:chat_size"]').click();
            await page.locator('.view_range_editor input[data-end="max"]').fill('64');
            await page.locator('.view_range_editor input[data-end="max"]').press('Enter');
            await expect.poll(async () => (await lastQuery(page))?.filter?.ranges).toEqual({ chat_size: { max: 64 * 1024 } });

            await page.reload();
            await awaitAppReady(page);
            await openCharactersPage(page);
            expect((await lastQuery(page)).filter.ranges).toEqual({ chat_size: { max: 64 * 1024 } });
            await expect(page.locator('.characters-page [id$=-character_search_pills] .view_range_pill')).toHaveCount(1);
        });

    });

    test('the order of the list is the one the picker shows', async ({ page }) => {
        await setList(page, { sort: 'create_date:asc' });

        await expect.poll(async () => (await lastQuery(page))?.sort).toMatchObject({ field: 'create_date', order: 'asc' });
        await expect(page.locator('.characters-page [id$=-character_sort_order]')).toContainText('Oldest');
    });
    test('#character_sort_order changes the query sort; charListRandomReroll reseeds random', async ({ page }) => {
        const picker = page.locator('.characters-page [id$=-character_sort_order]');
        await picker.click();
        await page.getByRole('option', { name: 'Z-A', exact: true }).click();
        await expect.poll(async () => (await lastQuery(page))?.sort).toMatchObject({ field: 'name', order: 'desc' });
        await expect(picker).toContainText('Z-A');
        await expect(page.locator('.characters-page [id$=-charListRandomReroll]')).toBeHidden();

        await picker.click();
        await picker.press('End');
        await picker.press('Enter');
        await expect.poll(async () => (await lastQuery(page))?.sort?.field).toBe('random');
        const first = (await lastQuery(page)).sort.seed;
        await page.locator('.characters-page [id$=-charListRandomReroll]').click();
        await expect.poll(async () => (await lastQuery(page))?.sort?.seed).not.toBe(first);
        await expect(picker).toContainText('Random');
    });

});
