import { test, expect } from './fixtures.js';
import { testSetup, openCharactersPage } from './frontent-test-utils.js';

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
 * @param {import('@playwright/test').Page} page
 */
async function recordQueries(page) {
    await page.evaluate(async () => {
        const { characterRepository } = await import('/scripts/character-repository.js');
        window['__queries'] = [];
        characterRepository.query = async (filter = {}, sort) => {
            if (!String(new Error().stack).includes('RossAscends-mods')) {
                window['__queries'].push({ filter: structuredClone(filter), sort: structuredClone(sort) });
            }
            return { seq: 0, token: null, rows: [], total: 0 };
        };
    });
}

/** @param {import('@playwright/test').Page} page */
function lastQuery(page) {
    return page.evaluate(() => window['__queries'].at(-1));
}

test.describe('character view', () => {
    test.beforeEach(async ({ page }) => {
        await testSetup.awaitST({ page });
        await awaitAppReady(page);
        await openCharactersPage(page);
        await recordQueries(page);
    });

    test('uses a filter set through FilterHelper as the view', async ({ page }) => {
        await page.evaluate(async () => {
            const listFilter = (await import('/scripts/characters-page.js')).charactersPageList().filter;
            const { FILTER_TYPES, FILTER_STATES } = await import('/scripts/filters.js');
            listFilter.setFilterData(FILTER_TYPES.FAV, FILTER_STATES.SELECTED.key);
            listFilter.setFilterData(FILTER_TYPES.SEARCH, 'by:alice castle');
        });

        await expect.poll(async () => (await lastQuery(page))?.filter).toMatchObject({ fav: true, search: 'creator:alice castle' });
        const view = await page.evaluate(async () => (await import('/scripts/characters-page.js')).charactersPageList().getView());
        expect(view).toMatchObject({
            text: 'castle',
            conditions: [{ field: 'creator', op: 'contains', value: 'alice' }],
            fav: true,
            group: undefined,
        });
    });

    test('exposes the list view to FilterHelper and the search box', async ({ page }) => {
        await page.evaluate(async () => {
            const list = (await import('/scripts/characters-page.js')).charactersPageList();
            list.setView({
                text: 'castle',
                conditions: [{ field: 'creator', op: 'contains', value: 'alice' }],
                fav: false,
            });
        });

        await expect.poll(async () => (await lastQuery(page))?.filter).toMatchObject({ fav: false, search: 'creator:alice castle' });
        const storedFilters = await page.evaluate(async () => {
            const listFilter = (await import('/scripts/characters-page.js')).charactersPageList().filter;
            const { FILTER_TYPES } = await import('/scripts/filters.js');
            return { search: listFilter.getFilterData(FILTER_TYPES.SEARCH), fav: listFilter.getFilterData(FILTER_TYPES.FAV) };
        });
        expect(storedFilters).toEqual({ search: 'creator:alice castle', fav: 'EXCLUDED' });
        await expect(page.locator('.characters-page [id$="-character_search_bar"]')).toHaveValue('castle');
        await expect(page.locator('.characters-page [id$=-character_search_pills] .search_pill[data-field]')).toHaveText(['Creatorcontainsalice']);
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
            const ids = names.map(name => `viewpill-${name}`);
            await page.evaluate(async (ids) => {
                const headers = window['stTest'].context().getRequestHeaders();
                for (const id of ids) {
                    const tag = { id, name: id, folder_type: 'NONE', is_hidden_on_character_card: false, color: '', color2: '', create_date: Date.now() };
                    const response = await fetch('/api/tags/create', { method: 'POST', headers, body: JSON.stringify({ tag }) });
                    if (!response.ok) throw new Error(`create ${id} -> ${response.status}`);
                }
            }, ids);
            return ids;
        }

        test('adds a tag pill from the server', async ({ page }) => {
            const [moon] = await makeTags(page, ['moon']);
            await openSearch(page);
            await page.locator('.view_pill_add').click();
            await page.locator('.view_pill_field_option[data-field="@tag"]').click();
            await page.locator('.view_pill_popover input').fill(moon);
            await page.locator(`.view_pill_field_option[data-tag-id="${moon}"]`).click();

            await expect.poll(async () => (await lastQuery(page))?.filter?.tags).toMatchObject({ include: [moon], exclude: [], mode: 'and' });
            await expect(page.locator(`.characters-page [id$=-character_search_pills] .view_tag_pill[data-tag-id="${moon}"] .search_pill_value`)).toHaveText(moon);
        });

        test('combines tag pills with and until toggled to or', async ({ page }) => {
            const [sun, sea] = await makeTags(page, ['sun', 'sea']);
            await page.evaluate(async (include) => {
                const list = (await import('/scripts/characters-page.js')).charactersPageList();
                list.setView({ tags: { include, exclude: [], mode: 'and' } });
            }, [sun, sea]);
            await expect.poll(async () => (await lastQuery(page))?.filter?.tags).toMatchObject({ include: [sun, sea], mode: 'and' });

            await openSearch(page);
            await page.locator('.characters-page [id$=-character_search_pills] .view_pill_joiner').click();
            await expect.poll(async () => (await lastQuery(page))?.filter?.tags?.mode).toBe('or');
            await expect(page.locator('.characters-page [id$=-character_search_pills] .view_pill_joiner')).toHaveText('or');

            await page.locator(`.characters-page [id$=-character_search_pills] .view_tag_pill[data-tag-id="${sea}"] .view_pill_op`).click();
            await expect.poll(async () => (await lastQuery(page))?.filter?.tags).toMatchObject({ include: [sun], exclude: [sea] });
            await expect(page.locator(`.characters-page [id$=-character_search_pills] .view_tag_pill[data-tag-id="${sea}"]`)).toHaveAttribute('data-op', 'not_has');
        });

        test('shows a tag from the tag filter as a pill', async ({ page }) => {
            const [star] = await makeTags(page, ['star']);
            await openSearch(page);
            await page.evaluate(async (id) => {
                const listFilter = (await import('/scripts/characters-page.js')).charactersPageList().filter;
                const { FILTER_TYPES } = await import('/scripts/filters.js');
                listFilter.setFilterData(FILTER_TYPES.TAG, { selected: [id], excluded: [] });
            }, star);

            await expect(page.locator(`.characters-page [id$=-character_search_pills] .view_tag_pill[data-tag-id="${star}"] .search_pill_value`)).toHaveText(star);
        });

        test('adds a favorites-only pill', async ({ page }) => {
            await openSearch(page);
            await page.locator('.view_pill_add').click();
            await page.locator('.view_pill_field_option[data-field="@fav"]').click();
            await expect.poll(async () => (await lastQuery(page))?.filter?.fav).toBe(true);

            await page.locator('.characters-page [id$=-character_search_pills] .view_fav_pill .search_pill_value').click();
            await expect.poll(async () => (await lastQuery(page))?.filter?.fav).toBe(false);
            const fav = await page.evaluate(async () => {
                const listFilter = (await import('/scripts/characters-page.js')).charactersPageList().filter;
                const { FILTER_TYPES } = await import('/scripts/filters.js');
                return listFilter.getFilterData(FILTER_TYPES.FAV);
            });
            expect(fav).toBe('EXCLUDED');

            await page.locator('.characters-page [id$=-character_search_pills] .view_fav_pill .search_pill_remove').click();
            await expect.poll(async () => 'fav' in ((await lastQuery(page))?.filter ?? {})).toBe(false);
        });

        test('adds a created date range pill', async ({ page }) => {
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

        test('sends a size range in bytes and keeps it after a reload', async ({ page }) => {
            await openSearch(page);
            await page.locator('.view_pill_add').click();
            await page.locator('.view_pill_field_option[data-field="@range:chat_size"]').click();
            await page.locator('.view_range_editor input[data-end="max"]').fill('64');
            await page.locator('.view_range_editor input[data-end="max"]').press('Enter');
            await expect.poll(async () => (await lastQuery(page))?.filter?.ranges).toEqual({ chat_size: { max: 64 * 1024 } });

            await page.reload();
            await awaitAppReady(page);
            const view = await page.evaluate(async () => (await import('/scripts/characters-page.js')).charactersPageList().getView());
            expect(view.ranges).toEqual({ chat_size: { max: 64 * 1024 } });
        });

    });

    test('uses the view sort for the request and the dropdown', async ({ page }) => {
        await page.evaluate(async () => {
            const list = (await import('/scripts/characters-page.js')).charactersPageList();
            list.setView({ sort: { field: 'create_date', order: 'asc' } });
        });

        await expect.poll(async () => (await lastQuery(page))?.sort).toEqual({ field: 'create_date', order: 'asc' });
        await expect(page.locator('.characters-page [id$=-character_sort_order]')).toContainText('Oldest');
    });
    test('changes the query and rerolls random order from the sort picker', async ({ page }) => {
        const picker = page.locator('.characters-page [id$=-character_sort_order]');
        await picker.click();
        await page.getByRole('option', { name: 'Z-A', exact: true }).click();
        await expect.poll(async () => (await lastQuery(page))?.sort).toEqual({ field: 'name', order: 'desc' });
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
