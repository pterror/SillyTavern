import { test, expect } from './fixtures.js';
import { testSetup, openCharactersPage, personaRows } from './frontent-test-utils.js';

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
 * @param {string} prefix
 * @param {number} n
 * @returns {Promise<string[]>}
 */
async function createCharacters(page, prefix, n) {
    return page.evaluate(async ({ prefix, n }) => {
        const { getRequestHeaders } = await import('./script.js');
        const avatars = [];
        for (let i = 0; i < n; i++) {
            const form = new FormData();
            form.set('ch_name', `${prefix} ${String(i).padStart(2, '0')}`);
            const response = await fetch('/api/characters/create', { method: 'POST', headers: getRequestHeaders({ omitContentType: true }), body: form });
            if (!response.ok) throw new Error(`create failed: ${response.status}`);
            avatars.push(await response.text());
        }
        return avatars;
    }, { prefix, n });
}

/**
 * Creates a persona with description 'old' from each character, then polls until `isPersona` reports them.
 * @param {import('@playwright/test').Page} page
 * @param {string[]} avatars
 * @param {string[]} names character names, matching `avatars`
 */
async function personasOf(page, avatars, names) {
    await page.evaluate(async (avatars) => {
        const { newUi } = await import('./scripts/new-ui-page.js');
        for (const avatar of avatars) {
            const made = await newUi().personas.fromCharacter(avatar, 'old');
            if (!made.ok) throw new Error(made.error);
        }
    }, avatars);
    await expect.poll(() => page.evaluate(async (names) => {
        const { isPersona } = await import('./scripts/personas.js');
        return names.every(name => isPersona(`${name} (Persona).png`));
    }, names)).toBe(true);
}

/**
 * @param {import('@playwright/test').Page} page
 * @param {string[]} avatars
 */
async function showInBulkMode(page, avatars) {
    await page.evaluate(async (avatars) => {
        const { getRequestHeaders } = await import('./script.js');
        const tagId = 'bulk';
        const post = (url, body) => fetch(url, { method: 'POST', headers: getRequestHeaders(), body: JSON.stringify(body) });
        await post('/api/tags/create', { tag: { id: tagId, name: tagId, folder_type: 'NONE', is_hidden_on_character_card: false, color: '', color2: '', create_date: 1 } });
        for (const avatar of avatars) await post('/api/tags/assign', { id: avatar, tagId });
    }, avatars);
    await openCharactersPage(page);
    await page.evaluate(async () => {
        const list = (await import('/scripts/characters-page.js')).charactersPageList();
        const { FILTER_TYPES } = await import('./scripts/filters.js');
        list.view.set('page_size', 5);
        list.filter.setFilterData(FILTER_TYPES.TAG, { selected: ['bulk'], excluded: [] });
    });
    await expect.poll(() => page.evaluate(async () => {
        const list = (await import('/scripts/characters-page.js')).charactersPageList();
        return list.pageContext().total;
    }), { timeout: 30000 }).toBe(avatars.length);
    await expect(page.locator('.characters-page-rows .character_select')).toHaveCount(Math.min(5, avatars.length));
    await page.locator('.characters-page [id$=-bulkEditButton]').click();
    await expect(page.locator('.characters-page [id$=-bulkSelectAllButton]')).toBeVisible();
}

/** @param {import('@playwright/test').Page} page */
const selectedRows = page => page.locator('.characters-page-rows .character_select.character_selected');

/**
 * @param {import('@playwright/test').Page} page
 * @param {string[]} avatars
 * @returns {Promise<Record<string, boolean>>}
 */
async function existing(page, avatars) {
    return page.evaluate(async (avatars) => {
        const { getRequestHeaders } = await import('./script.js');
        const response = await fetch('/api/characters/exists', { method: 'POST', headers: getRequestHeaders(), body: JSON.stringify({ ids: avatars }) });
        return response.json();
    }, avatars);
}

/**
 * @param {import('@playwright/test').Page} page
 * @param {string} avatar
 */
async function storedFav(page, avatar) {
    return page.evaluate(async (avatar) => {
        const { getRequestHeaders } = await import('./script.js');
        const response = await fetch('/api/characters/get', { method: 'POST', headers: getRequestHeaders(), body: JSON.stringify({ avatar_url: avatar }) });
        const character = await response.json();
        return character.fav === true || character.fav === 'true';
    }, avatar);
}

test.describe('bulk edit', () => {
    test.beforeEach(async ({ page }) => {
        await loadApp(page);
    });

    test('selects every page with select all', async ({ page }) => {
        const prefix = 'BulkAll';
        const avatars = await createCharacters(page, prefix, 12);
        await showInBulkMode(page, avatars);

        await page.locator('.characters-page [id$=-bulkSelectAllButton]').click();
        await expect(page.locator('.characters-page [id$=-bulkSelectedCount]')).toHaveText('~12');
        await expect(selectedRows(page)).toHaveCount(5);

        await page.locator('.characters-page-pagination .J-paginationjs-next').first().click();
        await expect(selectedRows(page)).toHaveCount(5);

        await page.locator('.characters-page [id$=-bulkDeleteButton]').click();
        await expect(page.locator('dialog[open] h3', { hasText: 'Delete selected characters? (12)' })).toBeVisible();
        await page.locator('dialog[open]').getByRole('button', { name: 'OK', exact: true }).click();

        await expect.poll(async () => Object.values(await existing(page, avatars)).filter(Boolean).length, { timeout: 20000 }).toBe(0);
    });

    test('favorites a shift-click range across pages', async ({ page }) => {
        const prefix = 'BulkRange';
        const avatars = await createCharacters(page, prefix, 12);
        await showInBulkMode(page, avatars);

        const positions = await page.locator('.characters-page-rows .character_select').evaluateAll(rows => rows.map(row => [row.getAttribute('data-avatar'), Number(row.getAttribute('data-list-position'))]));
        const start = positions[1];
        await page.locator(`.characters-page-rows .character_select[data-avatar="${start[0]}"]`).click();
        const firstRow = page.locator('.characters-page-rows .character_select').first();
        await page.locator('.characters-page-pagination .J-paginationjs-next').first().click();
        await expect(firstRow).toHaveAttribute('data-list-position', '5');
        await page.locator('.characters-page-pagination .J-paginationjs-next').first().click();
        await expect(firstRow).toHaveAttribute('data-list-position', '10');
        const lastPage = await page.locator('.characters-page-rows .character_select').evaluateAll(rows => rows.map(row => [row.getAttribute('data-avatar'), Number(row.getAttribute('data-list-position'))]));
        const end = lastPage.find(([, position]) => position === 10);
        await page.locator(`.characters-page-rows .character_select[data-avatar="${end[0]}"]`).click({ modifiers: ['Shift'] });
        await expect(page.locator('.characters-page [id$=-bulkSelectedCount]')).toHaveText('~10');

        const inRange = await page.evaluate(async () => {
            const { characterRepository } = await import('./scripts/character-repository.js');
            const list = (await import('/scripts/characters-page.js')).charactersPageList();
            const { query } = list.pageContext();
            const result = await characterRepository.query(query.filter, query.sort, 1, 100, ['rows']);
            return result.rows.slice(1, 11).map(row => (row.item ?? row).avatar);
        });

        await page.evaluate(async () => {
            const list = (await import('/scripts/characters-page.js')).charactersPageList();
            await list.bulk().handleContextMenuFavorite();
        });

        await expect.poll(async () => {
            const favs = await Promise.all(avatars.map(avatar => storedFav(page, avatar)));
            return avatars.filter((_, i) => favs[i]).sort();
        }, { timeout: 20000 }).toEqual([...inRange].sort());
    });

    test('clears the selection on another search', async ({ page }) => {
        const prefix = 'BulkClear';
        const avatars = await createCharacters(page, prefix, 6);
        await showInBulkMode(page, avatars);

        await page.locator('.characters-page [id$=-bulkSelectAllButton]').click();
        await expect(page.locator('.characters-page [id$=-bulkSelectedCount]')).toHaveText('~6');
        if (!(await page.locator('.characters-page [id$="-character_search_bar"]').isVisible())) await page.locator('.characters-page [data-action="search"]').click();
        await page.locator('.characters-page [id$="-character_search_bar"]').fill(`${prefix} 0`);
        await expect(page.locator('.characters-page [id$=-bulkSelectedCount]')).toHaveText('0');
        await expect(selectedRows(page)).toHaveCount(0);
    });

    test('asks only about existing personas when converting', async ({ page }) => {
        const prefix = 'BulkPersona';
        const avatars = await createCharacters(page, prefix, 5);
        await showInBulkMode(page, avatars);
        await personasOf(page, [avatars[1], avatars[3]], [`${prefix} 01`, `${prefix} 03`]);

        await page.locator('.characters-page [id$=-bulkSelectAllButton]').click();
        const converting = page.evaluate(async () => {
            const list = (await import('/scripts/characters-page.js')).charactersPageList();
            await list.bulk().handleContextMenuPersona();
        });

        const ask = page.locator('dialog[open]', { hasText: 'already exists as a persona' });
        await expect(ask).toBeVisible();
        await ask.getByText('Overwrite all', { exact: true }).click();
        await converting;

        const personas = ['00', '01', '02', '03', '04'].map(i => `${prefix} ${i} (Persona).png`);
        expect((await personaRows(page, personas)).map(row => row?.description ?? null)).toEqual(['', '', '', '', '']);
        await expect(page.locator('dialog[open]', { hasText: 'already exists as a persona' })).toHaveCount(0);
    });

    test('skips an existing persona and converts the rest', async ({ page }) => {
        const prefix = 'BulkSkip';
        const avatars = await createCharacters(page, prefix, 3);
        await showInBulkMode(page, avatars);
        await personasOf(page, [avatars[1]], [`${prefix} 01`]);

        await page.locator('.characters-page [id$=-bulkSelectAllButton]').click();
        const converting = page.evaluate(async () => {
            const list = (await import('/scripts/characters-page.js')).charactersPageList();
            await list.bulk().handleContextMenuPersona();
        });
        const ask = page.locator('dialog[open]', { hasText: `${prefix} 01 already exists as a persona` });
        await expect(ask).toBeVisible();
        await ask.getByText('Skip', { exact: true }).click();
        await converting;

        const personas = ['00', '01', '02'].map(i => `${prefix} ${i} (Persona).png`);
        expect((await personaRows(page, personas)).map(row => row?.description ?? null)).toEqual(['', 'old', '']);
    });
});
