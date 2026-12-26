import { test, expect } from './fixtures.js';
import { betweenConnection, CONNECTION } from './connection.js';
import { act, charactersPage, createCharacters, createTag, deleteCharacters, setList, testSetup } from './frontent-test-utils.js';

if (process.env.PLAYWRIGHT_CHROME_PATH) {
    test.use({ launchOptions: { executablePath: process.env.PLAYWRIGHT_CHROME_PATH } });
}

const CHANGE_DEBOUNCE_TIMEOUT_MS = 6000;

/** @param {string} term @param {number} count */
const numbered = (term, count) => Array.from({ length: count }, (_, i) => `${term} ${String(i).padStart(2, '0')}`);

async function awaitAppReady(page) {
    await page.evaluate(() => new Promise(resolve => {
        const { eventSource, eventTypes } = window['stTest'].context();
        eventSource.once(eventTypes.APP_READY, resolve);
    }));
}

/** @param {import('@playwright/test').Page} page */
const rows = page => charactersPage(page).locator('.characters-page-rows .character_select');
/** @param {import('@playwright/test').Page} page */
const nav = page => charactersPage(page).locator('.J-paginationjs-nav');

/**
 * Changes a character without the page's own code knowing, as another device would.
 * @param {import('@playwright/test').Page} page
 * @param {string} character id
 * @param {string} description
 */
async function changeDescription(page, character, description) {
    await page.evaluate(async ({ character, description }) => {
        const headers = window['stTest'].context().getRequestHeaders();
        const response = await fetch('/api/characters/merge-attributes', { method: 'POST', headers, body: JSON.stringify({ character, description, data: { description } }) });
        if (!response.ok) throw new Error(`merge-attributes failed: ${response.status}`);
    }, { character, description });
}

test('a character comes into and leaves a search as it changes', async ({ page }) => {
    await testSetup.awaitST({ page });
    const [character] = await createCharacters(page, ['Edited']);
    await setList(page, { search: 'description:editedmatch' });
    await expect(nav(page)).toContainText('.. 0');
    await changeDescription(page, character, 'editedmatch');
    await expect(rows(page)).toHaveCount(1);
    await expect(rows(page)).toContainText('Edited');
    await changeDescription(page, character, 'Changed');
    await expect(rows(page)).toHaveCount(0);
});

test('the number of characters goes down as they are deleted elsewhere', async ({ page }) => {
    await testSetup.awaitST({ page });
    const characters = await createCharacters(page, numbered('Counted', 12));
    await setList(page, { search: 'Counted', sort: 'name:asc', size: 10 });
    await expect(nav(page)).toHaveText('1-10 .. 12');
    await deleteCharacters(page, characters.slice(3));
    await expect(nav(page)).toHaveText('1-3 .. 3');
});

test.describe('the second page, scrolled', () => {
    const TERM = 'Pagekeep';
    const SCROLLED_TO = 100;

    /** @type {string[]} */
    let characters;
    const list = (/** @type {import('@playwright/test').Page} */ page) => charactersPage(page).locator('.characters-page-rows');
    const scrollTop = (/** @type {import('@playwright/test').Page} */ page) => list(page).evaluate(el => el.scrollTop);
    /** @returns {Promise<string | null>} the row at the top of the list's view */
    const topRow = (/** @type {import('@playwright/test').Page} */ page) => list(page).evaluate((list) => {
        const top = list.getBoundingClientRect().top + list.clientTop;
        return [...list.querySelectorAll('[data-search-result-id]')].find(r => r.getBoundingClientRect().bottom > top)?.getAttribute('data-search-result-id') ?? null;
    });

    /** @param {import('@playwright/test').Page} page */
    async function show(page) {
        await setList(page, { page: 2 });
        await expect(nav(page)).toContainText('11-20');
        // While the page is still being laid out, the list undoes scrolls.
        await expect.poll(async () => {
            const before = await scrollTop(page);
            await list(page).evaluate((el, top) => { el.scrollTop = top; }, SCROLLED_TO);
            return before;
        }).toBe(SCROLLED_TO);
    }

    test.beforeEach(async ({ page }) => {
        await page.setViewportSize({ width: 1400, height: 400 });
        await testSetup.awaitST({ page });
        characters = await createCharacters(page, numbered(TERM, 30));
        await setList(page, { search: TERM, sort: 'name:asc', size: 10, grid: false });
        await show(page);
    });

    /** @type {[string, (page: import('@playwright/test').Page, between: any) => Promise<unknown>, string][]} */
    const changes = [
        ['another character comes first', page => createCharacters(page, [`${TERM} 0`]), '.. 31'],
        ['a character on another page is deleted', page => deleteCharacters(page, [characters[25]]), '.. 29'],
        ['a character is duplicated', page => act(page, 'characters.duplicate', { character: characters[25] }), '.. 31'],
        ['a tag comes to a character above', page => createTag(page, 'Keeptag', { on: [characters[10]] }), '.. 30'],
    ];
    for (const [what, change, count] of changes) {
        test(`stays when ${what}`, async ({ page }) => {
            const before = await topRow(page);
            await change(page, null);
            await expect(nav(page)).toContainText(count);
            await page.waitForTimeout(500);
            expect(await topRow(page)).toBe(before);
        });
    }

    /** @type {[string, (page: import('@playwright/test').Page) => Promise<unknown>][]} */
    const queries = [
        ['search', async (page) => {
            const search = charactersPage(page).locator('[id$="-character_search_bar"]');
            if (!(await search.isVisible())) await charactersPage(page).locator('[data-action="search"]').click();
            await search.fill('Pagekee');
        }],
        ['order', async (page) => {
            await charactersPage(page).locator('[id$="-character_sort_order"]').click();
            await page.getByRole('option', { name: 'Z-A', exact: true }).click();
        }],
        ['favorites', async page => {
            for (const character of characters) await act(page, 'characters.favorite', { character, favorite: true });
            await charactersPage(page).locator('.rm_tag_filter .tag[data-tag-id="1"]').click();
        }],
    ];
    for (const [what, change] of queries) {
        test(`starts at the top of the first page on another ${what}`, async ({ page }) => {
            await change(page);
            await expect(nav(page)).toContainText('1-10 ..');
            await expect.poll(() => scrollTop(page)).toBe(0);
        });
    }
});

test.describe('connection lost', () => {
    const waitingNotice = (/** @type {import('@playwright/test').Page} */ page) => page.locator('[data-kit="notices"]', { hasText: 'Not connected to the server. Trying again…' });

    test('tries again with growing pauses, says so after 10s, and reads what it missed', async ({ page }) => {
        test.setTimeout(90000);
        const between = await betweenConnection(page);
        let changes = 0;
        page.on('request', request => {
            if (new URL(request.url()).pathname === '/api/characters/changes') changes++;
        });
        await testSetup.awaitST({ page });
        await awaitAppReady(page);
        await page.route(`**${CONNECTION}?*`, route => route.abort());
        const changesBefore = changes;
        const from = between.attempts.length;
        between.down = true;
        const lostAt = Date.now();
        between.cut({ forget: true });

        await expect(waitingNotice(page)).toHaveCount(1, { timeout: 30000 });
        expect(Date.now() - lostAt).toBeGreaterThanOrEqual(10000);
        await expect.poll(() => between.attempts.length - from, { timeout: 30000 }).toBeGreaterThanOrEqual(5);
        const gaps = between.attempts.slice(from + 1, from + 5).map((at, i) => at - between.attempts[from + i]);
        gaps.slice(1).forEach((gap, i) => expect(gap).toBeGreaterThan(gaps[i]));
        expect(changes).toBe(changesBefore);

        between.down = false;
        await expect(waitingNotice(page)).toHaveCount(0, { timeout: 40000 });
        await expect.poll(() => changes, { timeout: CHANGE_DEBOUNCE_TIMEOUT_MS }).toBeGreaterThan(changesBefore);
    });

    test('names the setting a proxy needs when only WebSocket connections are refused', async ({ page }) => {
        const between = await betweenConnection(page);
        await testSetup.awaitST({ page });
        between.down = true;
        between.cut();
        const notice = page.locator('[data-kit="notices"] [data-kit="status"]');
        await expect(notice).toHaveText('The proxy in front of the server blocks WebSocket connections. Set it to pass on the “Upgrade” header (see docs/proxy.md).', { timeout: 15000 });
        between.down = false;
        await expect(notice).toHaveCount(0, { timeout: 15000 });
    });

    test('names that setting while the app is still opening', async ({ page }) => {
        const between = await betweenConnection(page);
        between.down = true;
        await page.goto('/');
        const notice = page.locator('[data-kit="notices"] [data-kit="status"]');
        await expect(notice).toContainText('Set it to pass on the “Upgrade” header', { timeout: 15000 });
        between.down = false;
        await expect(notice).toHaveCount(0, { timeout: 40000 });
    });

    test('an action whose answer was lost is done once', async ({ page }) => {
        const between = await betweenConnection(page);
        await testSetup.awaitST({ page });
        /** @type {string[]} */
        const sent = [];
        /** @type {string[]} */
        const lost = [];
        between.onAction = action => {
            if (action.type === 'worldbuilding.createWorld') sent.push(action.id);
        };
        between.onAnswer = id => {
            if (!sent.includes(id) || lost.length > 0) return true;
            lost.push(id);
            between.cut();
            return false;
        };
        const answer = await page.evaluate(async () => {
            const { connected } = await import('/scripts/request-headers.js');
            return connected.session.act(connected.session.home(), 'worldbuilding.createWorld', { name: 'Once', overview: { layout: { regionsByNestingLevel: [], cardTextCharacters: 0 }, ahead: 1 } });
        });
        expect(answer.ok).toBe(true);
        expect(lost).toHaveLength(1);
        const names = await page.evaluate(async () => (await import('/scripts/world-links.js')).worlds().map(world => world.name));
        expect(names.filter(name => name.startsWith('Once'))).toEqual(['Once']);
    });
});
