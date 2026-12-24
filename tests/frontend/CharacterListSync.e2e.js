import { test, expect } from './fixtures.js';
import { betweenConnection, CONNECTION } from './connection.js';
import { testSetup, openCharactersPage } from './frontent-test-utils.js';

if (process.env.PLAYWRIGHT_CHROME_PATH) {
    test.use({ launchOptions: { executablePath: process.env.PLAYWRIGHT_CHROME_PATH } });
}

const TOP_SEARCH_PAGE_SIZE = 500;
const CHANGE_DEBOUNCE_TIMEOUT_MS = 6000;
const QUIET_MS = 800;

async function awaitAppReady(page) {
    await page.evaluate(() => new Promise(resolve => {
        const { eventSource, eventTypes } = window['stTest'].context();
        eventSource.once(eventTypes.APP_READY, resolve);
    }));
}

/**
 * @param {import('@playwright/test').Page} page
 */
async function instrument(page) {
    const log = {
        between: await betweenConnection(page),
        /** @type {{ search: string|undefined, pageSize: number, page: number, fav: boolean|undefined }[]} */
        queries: [],
        /** @type {(string|undefined)[]} */
        sortFields: [],
        changes: 0,
        inFlight: 0,
        lastActivity: Date.now(),
        /** @type {(() => void)[]} */
        held: [],
        hold: false,
    };
    await page.route('**/api/characters/query', async route => {
        const body = route.request().postDataJSON() ?? {};
        log.queries.push({ search: body.filter?.search, pageSize: body.pageSize, page: body.page, fav: body.filter?.fav });
        log.sortFields.push(body.sort?.field);
        log.inFlight++;
        log.lastActivity = Date.now();
        if (log.hold) {
            await new Promise(resolve => log.held.push(() => resolve(undefined)));
        }
        try {
            await route.continue();
        } finally {
            log.inFlight--;
            log.lastActivity = Date.now();
        }
    });
    const onSyncActivity = request => {
        const pathname = new URL(request.url()).pathname;
        if (pathname === '/api/characters/changes' || pathname.startsWith('/api/groups/')) {
            log.lastActivity = Date.now();
        }
    };
    page.on('requestfinished', onSyncActivity);
    page.on('requestfailed', onSyncActivity);
    page.on('request', request => {
        onSyncActivity(request);
        if (request.method() === 'POST' && new URL(request.url()).pathname === '/api/characters/changes') {
            log.changes++;
        }
    });
    return log;
}

async function waitForQuiet(log, quietMs = QUIET_MS) {
    const since = Date.now();
    await expect.poll(() => log.inFlight === 0 && Date.now() - Math.max(since, log.lastActivity) >= quietMs, { timeout: 30000 }).toBe(true);
}

/**
 * Changes the library without telling the page's own code, as another device would.
 * @param {import('@playwright/test').Page} page
 */
async function changeLibrary(page) {
    await page.evaluate(async () => {
        const form = new FormData();
        form.set('ch_name', 'Elsewhere');
        const response = await fetch('/api/characters/create', { method: 'POST', headers: window['stTest'].context().getRequestHeaders({ omitContentType: true }), body: form });
        if (!response.ok) throw new Error(`create failed: ${response.status}`);
    });
}

function pageQueries(log, from = 0) {
    return log.queries.slice(from).filter(q => q.pageSize !== TOP_SEARCH_PAGE_SIZE && q.fav !== true);
}

async function listShowing(page) {
    return page.evaluate(async () => {
        const { charactersPageList } = await import('/scripts/characters-page.js');
        return charactersPageList()?.showing() ?? false;
    });
}

/** @param {import('@playwright/test').Page} page */
async function setSearchTerm(page, log, term) {
    if (!(await page.locator('.characters-page [id$="-character_search_bar"]').isVisible())) {
        await page.locator('.characters-page [data-action="search"]').click();
    }
    await page.locator('.characters-page [id$="-character_search_bar"]').fill(term);
    await expect.poll(() => pageQueries(log).some(q => q.search === term)).toBe(true);
    await waitForQuiet(log);
}

/**
 * Saves `description` with `/api/characters/merge-attributes`, then calls `getOneCharacter` and `characterSaved` as a
 * local character edit does.
 * @param {import('@playwright/test').Page} page
 * @param {string} avatar
 * @param {string} description
 */
async function saveDescription(page, avatar, description) {
    await page.evaluate(async ({ avatar, description }) => {
        const headers = window['stTest'].context().getRequestHeaders();
        const response = await fetch('/api/characters/merge-attributes', { method: 'POST', headers, body: JSON.stringify({ avatar, description, data: { description } }) });
        if (!response.ok) throw new Error(`merge-attributes failed: ${response.status}`);
        const { characterSaved, getOneCharacter } = await import('/scripts/character-list.js');
        const { charactersStore } = await import('/scripts/character-store.js');
        const { characterRepository } = await import('/scripts/character-repository.js');
        await getOneCharacter(avatar);
        await characterSaved(charactersStore.get(avatar) ?? await characterRepository.full(avatar));
    }, { avatar, description });
}

test.describe('a change to the library', () => {
    /** @type {Awaited<ReturnType<typeof instrument>>} */
    let log;

    test.beforeEach(async ({ page }) => {
        log = await instrument(page);
        await page.setViewportSize({ width: 1400, height: 900 });
        await testSetup.awaitST({ page });
        await awaitAppReady(page);
        await openCharactersPage(page);
        await expect.poll(() => listShowing(page)).toBe(true);
        await waitForQuiet(log);
    });

    test('characterSaved updates an active description: search without a notice', async ({ page }) => {
        const name = 'Localedit';
        const term = `${name}match`;
        const avatar = await page.evaluate(async name => {
            const headers = window['stTest'].context().getRequestHeaders({ omitContentType: true });
            const form = new FormData();
            form.set('ch_name', name);
            const response = await fetch('/api/characters/create', { method: 'POST', headers, body: form });
            if (!response.ok) throw new Error(`create failed: ${response.status}`);
            return response.text();
        }, name);
        await setSearchTerm(page, log, `description:${term}`);
        const rows = page.locator('.characters-page-rows .character_select');
        await expect(rows).toHaveCount(0);

        const editDescription = description => saveDescription(page, avatar, description);

        await editDescription(term);
        await expect(rows).toHaveCount(1);
        await expect(rows).toContainText(name);
        await editDescription('Changed');
        await expect(rows).toHaveCount(0);
    });
});

test.describe('charactersPageList scroll on re-render', () => {
    const CHARACTER_COUNT = 40;
    const SCROLLED_TO = 200;

    /** @type {Awaited<ReturnType<typeof instrument>>} */
    let log;

    /**
     * @param {import('@playwright/test').Page} page
     * @param {string} term
     */
    async function createCharacters(page, term) {
        await page.evaluate(async ({ term, count }) => {
            // @ts-ignore
            const headers = stTest.context().getRequestHeaders({ omitContentType: true });
            for (let i = 0; i < count; i++) {
                const form = new FormData();
                form.set('ch_name', `${term} ${i}`);
                const response = await fetch('/api/characters/create', { method: 'POST', headers, body: form });
                if (!response.ok) throw new Error(`create failed: ${response.status}`);
            }
        }, { term, count: CHARACTER_COUNT });
    }

    /** @param {import('@playwright/test').Page} page */
    async function listScrollTop(page) {
        return page.locator('.characters-page-rows').evaluate(el => el.scrollTop);
    }

    /**
     * @param {import('@playwright/test').Page} page
     * @param {string} term
     */
    async function showSearchResults(page, term) {
        await setSearchTerm(page, log, term);
        await expect(page.locator('.characters-page-rows .character_select')).toHaveCount(CHARACTER_COUNT);
    }

    /**
     * @param {import('@playwright/test').Page} page
     */
    async function scrollList(page) {
        await page.locator('.characters-page-rows').evaluate((el, top) => { el.scrollTop = top; }, SCROLLED_TO);
        expect(await listScrollTop(page)).toBe(SCROLLED_TO);
    }

    test.beforeEach(async ({ page }) => {
        log = await instrument(page);
        await page.setViewportSize({ width: 1280, height: 400 });
        await testSetup.awaitST({ page });
        await awaitAppReady(page);
    });

    test('keeps scroll position on a change message with a search term', async ({ page }) => {
        const term = 'Scrollkeep';
        await createCharacters(page, term);
        await page.reload();
        await awaitAppReady(page);
        await openCharactersPage(page);
        await expect.poll(() => listShowing(page)).toBe(true);
        await waitForQuiet(log);
        await showSearchResults(page, term);
        await scrollList(page);
        const from = log.queries.length;
        const changesBefore = log.changes;

        await changeLibrary(page);
        await expect.poll(() => log.changes, { timeout: CHANGE_DEBOUNCE_TIMEOUT_MS }).toBeGreaterThan(changesBefore);
        await waitForQuiet(log);

        expect(pageQueries(log, from)).toHaveLength(1);
        expect(await listScrollTop(page)).toBe(SCROLLED_TO);
    });

    test('keeps scroll position on refreshCurrentPage()', async ({ page }) => {
        const term = 'Scrollkeep';
        await createCharacters(page, term);
        await page.reload();
        await awaitAppReady(page);
        await openCharactersPage(page);
        await expect.poll(() => listShowing(page)).toBe(true);
        await waitForQuiet(log);
        await showSearchResults(page, term);
        await scrollList(page);
        const from = log.queries.length;

        expect(await page.evaluate(async () => {
            const { charactersPageList } = await import('/scripts/characters-page.js');
            return charactersPageList().refreshCurrentPage();
        })).toBe(true);
        await waitForQuiet(log);

        expect(pageQueries(log, from)).toHaveLength(1);
        expect(await listScrollTop(page)).toBe(SCROLLED_TO);
    });
});

test.describe('charactersPageList page and scroll on background refresh', () => {
    const CHARACTER_COUNT = 30;
    const PAGE_SIZE = 10;
    const SCROLLED_TO = 100;

    /** @type {Awaited<ReturnType<typeof instrument>>} */
    let log;
    let term;
    /** @type {string[]} */
    let avatars;

    const listPageQueries = (from) => pageQueries(log, from).filter(q => q.pageSize === PAGE_SIZE);
    const listScrollTop = page => page.locator('.characters-page-rows').evaluate(el => el.scrollTop);
    /** @returns {Promise<string | null>} the row at the top of the list's view */
    const topRow = page => page.locator('.characters-page-rows').evaluate((list) => {
        const top = list.getBoundingClientRect().top + list.clientTop;
        return [...list.querySelectorAll('[data-search-result-id]')].find(r => r.getBoundingClientRect().bottom > top)?.getAttribute('data-search-result-id') ?? null;
    });
    /** @type {string | null} */
    let scrolledTo = null;
    const currentPage = page => page.evaluate(async () => (await import('/scripts/characters-page.js')).charactersPageList().view.get('page', 1));

    test.beforeEach(async ({ page }) => {
        log = await instrument(page);
        await page.setViewportSize({ width: 1400, height: 400 });
        await testSetup.awaitST({ page });
        await awaitAppReady(page);
        term = 'Pagekeep';
        avatars = await page.evaluate(async ({ term, count, size }) => {
            // @ts-ignore
            const headers = stTest.context().getRequestHeaders({ omitContentType: true });
            const created = [];
            for (let i = 0; i < count; i++) {
                const form = new FormData();
                form.set('ch_name', `${term} ${String(i).padStart(2, '0')}`);
                const response = await fetch('/api/characters/create', { method: 'POST', headers, body: form });
                if (!response.ok) throw new Error(`create failed: ${response.status}`);
                created.push(await response.text());
            }
            return created;
        }, { term, count: CHARACTER_COUNT });
        await page.reload();
        await awaitAppReady(page);
        await openCharactersPage(page);
        await expect.poll(() => listShowing(page)).toBe(true);
        await page.evaluate(async (size) => {
            const list = (await import('/scripts/characters-page.js')).charactersPageList();
            list.view.set('page_size', size);
            await list.print(true);
        }, PAGE_SIZE);
        await waitForQuiet(log);
    });

    async function searchCreated(page) {
        await setSearchTerm(page, log, term);
        await expect.poll(() => page.locator('.characters-page-rows .character_select').count()).toBeGreaterThanOrEqual(PAGE_SIZE);
    }

    async function toPage2Scrolled(page) {
        await page.evaluate(async () => (await import('/scripts/characters-page.js')).charactersPageList().goToPage(2));
        await waitForQuiet(log);
        expect(await currentPage(page)).toBe(2);
        const listSize = () => page.locator('.characters-page-rows').evaluate(el => `${el.clientHeight}:${el.scrollHeight}`);
        await expect.poll(async () => {
            const before = await listSize();
            await page.waitForTimeout(100);
            return before === await listSize();
        }).toBe(true);
        await page.locator('.characters-page-rows').evaluate((el, top) => { el.scrollTop = top; }, SCROLLED_TO);
        expect(await listScrollTop(page)).toBe(SCROLLED_TO);
        scrolledTo = await topRow(page);
        return log.queries.length;
    }

    async function expectPage2Cached(page, from) {
        expect(listPageQueries(from).length).toBeGreaterThan(0);
        expect(listPageQueries(from).at(-1).page).toBe(2);
        expect(await currentPage(page)).toBe(2);
        expect(await topRow(page)).toBe(scrolledTo);
    }

    async function duplicateFirstRow(page) {
        await page.evaluate(async () => {
            const avatar = document.querySelector('.characters-page-rows .character_select[data-avatar]').getAttribute('data-avatar');
            const { duplicateCharacter } = await import('/script.js');
            await duplicateCharacter({ avatar, silent: true });
        });
    }

    test('keeps page and scroll on a change message with a search term', async ({ page }) => {
        await searchCreated(page);
        const from = await toPage2Scrolled(page);
        const changesBefore = log.changes;

        await changeLibrary(page);
        await expect.poll(() => log.changes, { timeout: CHANGE_DEBOUNCE_TIMEOUT_MS }).toBeGreaterThan(changesBefore);
        await expect.poll(() => listPageQueries(from).length).toBeGreaterThan(0);
        await waitForQuiet(log);

        await expectPage2Cached(page, from);
    });

    test('keeps page and scroll when the server forgot the window', async ({ page }) => {
        const from = await toPage2Scrolled(page);
        const changesBefore = log.changes;

        log.between.cut({ forget: true });
        await expect.poll(() => log.changes, { timeout: CHANGE_DEBOUNCE_TIMEOUT_MS }).toBeGreaterThan(changesBefore);
        await expect.poll(() => listPageQueries(from).length).toBeGreaterThan(0);
        await waitForQuiet(log);

        await expectPage2Cached(page, from);
    });

    test('keeps page and scroll when duplicating a character', async ({ page }) => {
        const from = await toPage2Scrolled(page);

        await duplicateFirstRow(page);
        await waitForQuiet(log);

        await expectPage2Cached(page, from);
    });

    test('keeps page and scroll when a sync drops a filter on a deleted tag', async ({ page }) => {
        const from = await toPage2Scrolled(page);
        const staleTagId = 'stale';
        await page.evaluate(async (staleTagId) => {
            const { charactersPageList } = await import('/scripts/characters-page.js');
            const { FILTER_TYPES } = await import('/scripts/filters.js');
            const { filter } = charactersPageList();
            const { selected, excluded } = filter.getFilterData(FILTER_TYPES.TAG);
            filter.setFilterData(FILTER_TYPES.TAG, { selected, excluded: [...excluded, staleTagId] }, true);
        }, staleTagId);
        const changesBefore = log.changes;

        await changeLibrary(page);
        await expect.poll(() => log.changes, { timeout: CHANGE_DEBOUNCE_TIMEOUT_MS }).toBeGreaterThan(changesBefore);
        await expect.poll(() => listPageQueries(from).length).toBeGreaterThan(0);
        await waitForQuiet(log);

        expect(await page.evaluate(async () => {
            const { charactersPageList } = await import('/scripts/characters-page.js');
            const { FILTER_TYPES } = await import('/scripts/filters.js');
            return charactersPageList().filter.getFilterData(FILTER_TYPES.TAG).excluded;
        })).not.toContain(staleTagId);
        await expectPage2Cached(page, from);
    });

    test('keeps page and scroll when a character off the page is saved', async ({ page }) => {
        const from = await toPage2Scrolled(page);

        await saveDescription(page, avatars[0], 'Updated');
        await expect.poll(() => listPageQueries(from).length).toBeGreaterThan(0);
        await waitForQuiet(log);

        await expectPage2Cached(page, from);
    });

    test('keeps page and scroll when a tag is added to a character', async ({ page }) => {
        const from = await toPage2Scrolled(page);

        await page.evaluate(async ({ avatar }) => {
            const { getRequestHeaders } = await import('/script.js');
            const post = (url, body) => fetch(url, { method: 'POST', headers: getRequestHeaders(), body: JSON.stringify(body) });
            const tag = { id: crypto.randomUUID(), name: 'Keeptag' };
            await post('/api/tags/create', { tag });
            await post('/api/tags/assign', { id: avatar, tagId: tag.id });
        }, { avatar: avatars[0] });
        await expect.poll(() => listPageQueries(from).length).toBeGreaterThan(0);
        await waitForQuiet(log);

        await expectPage2Cached(page, from);
    });

    test.describe('on a user query change', () => {
        async function expectPage1Top(page) {
            expect(await currentPage(page)).toBe(1);
            expect(await listScrollTop(page)).toBe(0);
        }

        test('resets to the top of page 1 on a search term change', async ({ page }) => {
            await searchCreated(page);
            await page.locator('.characters-page [id$="-character_search_bar"]').fill('');
            await expect.poll(() => page.evaluate(async () => {
                const { charactersPageList } = await import('/scripts/characters-page.js');
                return charactersPageList().hasActiveSearch();
            })).toBe(false);
            await waitForQuiet(log);
            const from = await toPage2Scrolled(page);

            await page.locator('.characters-page [id$="-character_search_bar"]').fill(term);
            await expect.poll(() => listPageQueries(from).some(q => q.search === term)).toBe(true);
            await waitForQuiet(log);

            await expectPage1Top(page);
        });

        test('resets to the top of page 1 on a filter change', async ({ page }) => {
            await page.evaluate(async (avatars) => {
                // @ts-ignore
                const headers = stTest.context().getRequestHeaders();
                const response = await fetch('/api/characters/fav', {
                    method: 'POST',
                    headers,
                    body: JSON.stringify({ bulk: avatars.map(avatar => ({ avatar, fav: true })) }),
                });
                if (!response.ok) throw new Error(`fav failed: ${response.status}`);
            }, avatars);
            await toPage2Scrolled(page);

            await page.locator('.characters-page .rm_tag_filter .tag[data-tag-id="1"]').click();
            await waitForQuiet(log);

            expect(await page.evaluate(async () => {
                const { charactersPageList } = await import('/scripts/characters-page.js');
                const { FILTER_TYPES } = await import('/scripts/filters.js');
                return charactersPageList().filter.getFilterData(FILTER_TYPES.FAV);
            })).toBe('SELECTED');
            await expectPage1Top(page);
        });

        test('resets to the top of page 1 on a sort change', async ({ page }) => {
            const from = await toPage2Scrolled(page);

            await page.evaluate(async () => {
                const { charactersPageList } = await import('/scripts/characters-page.js');
                const list = charactersPageList();
                const sort = list.getView().sort;
                list.setSort(sort.field === 'name' && sort.order === 'desc' ? 'name:asc' : 'name:desc');
            });
            await expect.poll(() => listPageQueries(from).length).toBeGreaterThan(0);
            await waitForQuiet(log);

            await expectPage1Top(page);
        });
    });
});

test.describe('connection lost', () => {
    const waitingNotice = (/** @type {import('@playwright/test').Page} */ page) => page.locator('#toast-container .toast-warning .toast-message', { hasText: 'Not connected to the server. Retrying...' });

    test('tries again with growing pauses, says so after 10s, and reads what it missed', async ({ page }) => {
        test.setTimeout(90000);
        const log = await instrument(page);
        const { between } = log;
        await testSetup.awaitST({ page });
        await awaitAppReady(page);
        await waitForQuiet(log);
        await page.route(`**${CONNECTION}?*`, route => route.abort());
        const changesBefore = log.changes;
        const from = between.attempts.length;
        between.down = true;
        const lostAt = Date.now();
        between.cut({ forget: true });

        await expect(waitingNotice(page)).toHaveCount(1, { timeout: 30000 });
        expect(Date.now() - lostAt).toBeGreaterThanOrEqual(10000);
        await expect.poll(() => between.attempts.length - from, { timeout: 30000 }).toBeGreaterThanOrEqual(5);
        const gaps = between.attempts.slice(from + 1, from + 5).map((at, i) => at - between.attempts[from + i]);
        gaps.slice(1).forEach((gap, i) => expect(gap).toBeGreaterThan(gaps[i]));
        expect(log.changes).toBe(changesBefore);

        between.down = false;
        await expect(waitingNotice(page)).toHaveCount(0, { timeout: 40000 });
        await expect.poll(() => log.changes, { timeout: CHANGE_DEBOUNCE_TIMEOUT_MS }).toBeGreaterThan(changesBefore);
    });

    test('names the setting a proxy needs when only WebSocket connections are refused', async ({ page }) => {
        const between = await betweenConnection(page);
        await testSetup.awaitST({ page });
        between.down = true;
        between.cut();
        const notice = page.locator('#toast-container .toast-error .toast-message');
        await expect(notice).toHaveText('The proxy in front of the server blocks WebSocket connections. Set it to pass on the "Upgrade" header (see docs/proxy.md).', { timeout: 15000 });
        between.down = false;
        await expect(notice).toHaveCount(0, { timeout: 15000 });
    });

    test('names that setting while the app is still opening', async ({ page }) => {
        const between = await betweenConnection(page);
        between.down = true;
        await page.goto('/');
        const notice = page.locator('#toast-container .toast-error .toast-message');
        await expect(notice).toContainText('Set it to pass on the "Upgrade" header', { timeout: 15000 });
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
            const { act, homeSession } = await import('/scripts/tab-session.js');
            return act(homeSession(), 'worldbuilding.createWorld', { name: 'Once', overview: { layout: { regionsByNestingLevel: [], cardTextCharacters: 0 }, ahead: 1 } });
        });
        expect(answer.ok).toBe(true);
        expect(lost).toHaveLength(1);
        const names = await page.evaluate(async () => (await import('/scripts/world-links.js')).worlds().map(world => world.name));
        expect(names.filter(name => name.startsWith('Once'))).toEqual(['Once']);
    });
});
