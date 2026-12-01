import { test, expect } from './fixtures.js';
import { testSetup, openCharacterManagementDrawer, setStackedDrawers } from './frontent-test-utils.js';

if (process.env.PLAYWRIGHT_CHROME_PATH) {
    test.use({ launchOptions: { executablePath: process.env.PLAYWRIGHT_CHROME_PATH } });
}

const TOP_SEARCH_PAGE_SIZE = 500;
const CHANGE_DEBOUNCE_TIMEOUT_MS = 6000;
const QUIET_MS = 800;
const EVENT_SOURCE_CONNECTING = 0;
const EVENT_SOURCE_OPEN = 1;
const EVENT_SOURCE_CLOSED = 2;

async function awaitAppReady(page) {
    await page.evaluate(() => new Promise(resolve => {
        const { eventSource, eventTypes } = window['stTest'].context();
        eventSource.once(eventTypes.APP_READY, resolve);
    }));
}

/**
 * @param {import('@playwright/test').Page} page
 * @param {boolean} on
 */
async function setGalleryFullscreen(page, on) {
    const panel = page.locator('#right-nav-panel');
    if (await panel.evaluate(el => el.classList.contains('galleryFullscreen')) === on) return;
    const saved = page.waitForResponse(response => response.url().endsWith('/api/settings/save-partial')
        && response.ok()
        && (response.request().postData() ?? '').includes('charGalleryFullscreen'));
    await page.locator('#galleryFullscreenToggle').evaluate(el => el.click());
    await saved;
}

/**
 * @param {import('@playwright/test').Page} page
 */
async function coverListWithCharacterInfo(page) {
    await setStackedDrawers(page, true);
    await setGalleryFullscreen(page, false);
    await page.locator('#rm_button_create').click();
    await expect.poll(() => listShowing(page)).toBe(false);
}

const STREAM_ROUTE = /\/api\/characters\/changes\/stream(\?|$)/;
const TAB_SESSION = '0190a1b2-0000-7000-8000-00000000e2e1';

/**
 * @param {import('@playwright/test').Page} page
 */
async function instrument(page) {
    await page.addInitScript(() => {
        const NativeEventSource = window.EventSource;
        window['__changeStreams'] = [];
        window['__streamEvents'] = [];
        window.EventSource = class extends NativeEventSource {
            constructor(...args) {
                // @ts-ignore
                super(...args);
                window['__changeStreams'].push(this);
                const record = type => window['__streamEvents'].push({ type, at: performance.now(), readyState: this.readyState });
                record('create');
                this.addEventListener('error', () => record('error'));
                this.addEventListener('open', () => record('open'));
            }
        };
        window['__notice'] = { addedAt: null, removedAt: null };
        const isNotice = node => node instanceof Element && node.matches('.toast-warning') && node.textContent.includes('Live updates are disconnected');
        new MutationObserver(mutations => {
            for (const mutation of mutations) {
                if (window['__notice'].addedAt === null && [...mutation.addedNodes].some(isNotice)) window['__notice'].addedAt = performance.now();
                if (window['__notice'].removedAt === null && [...mutation.removedNodes].some(isNotice)) window['__notice'].removedAt = performance.now();
            }
        }).observe(document, { childList: true, subtree: true });
    });
    await page.route(STREAM_ROUTE, async route => {
        const notices = await disconnectedNotice(page).count();
        log.streamRequests.push({ at: Date.now(), status: log.streamStatus, notices });
        const session = new URL(route.request().url()).searchParams.get('session') ?? TAB_SESSION;
        await route.fulfill({
            status: log.streamStatus,
            headers: { 'Content-Type': 'text/event-stream' },
            body: `retry: ${log.streamRetry}\ndata: ${JSON.stringify({ type: 'session', session, held: false, place: null })}\n\n: quiet\n\n`,
        });
    });

    const log = {
        streamStatus: 200,
        streamRetry: 86400000,
        /** @type {{ at: number, status: number, notices: number }[]} */
        streamRequests: [],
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
 * @param {import('@playwright/test').Page} page
 * @param {object} message
 */
async function sendStreamMessage(page, message) {
    await page.evaluate((data) => {
        const streams = window['__changeStreams'].filter(s => new URL(s.url).pathname === '/api/characters/changes/stream');
        if (!streams.length) throw new Error('no /changes/stream EventSource');
        for (const stream of streams) {
            stream.onmessage(new MessageEvent('message', { data }));
        }
    }, JSON.stringify(message));
}

function pageQueries(log, from = 0) {
    return log.queries.slice(from).filter(q => q.pageSize !== TOP_SEARCH_PAGE_SIZE && q.fav !== true);
}

function topSearchQueries(log, from = 0) {
    return log.queries.slice(from).filter(q => q.pageSize === TOP_SEARCH_PAGE_SIZE);
}

async function listShowing(page) {
    return page.locator('#right-nav-panel').evaluate(el => el.classList.contains('openDrawer') && getComputedStyle(el).visibility !== 'hidden');
}

/** @param {import('@playwright/test').Page} page */
async function setSearchTerm(page, log, term) {
    if (!(await page.locator('#character_search_bar').isVisible())) {
        await page.locator('#rm_button_search').click();
    }
    await page.locator('#character_search_bar').fill(term);
    await expect.poll(() => pageQueries(log).some(q => q.search === term)).toBe(true);
    await waitForQuiet(log);
}

/**
 * Saves a character's description from the page, as a local character edit does.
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

test.describe('change message ({}) on /changes/stream', () => {
    /** @type {Awaited<ReturnType<typeof instrument>>} */
    let log;

    test.beforeEach(async ({ page }) => {
        log = await instrument(page);
        await testSetup.awaitST({ page });
        await awaitAppReady(page);
        await openCharacterManagementDrawer(page);
        await expect.poll(() => listShowing(page)).toBe(true);
        await waitForQuiet(log);
    });

    test('updates an active search on a local character edit without a stream message', async ({ page }) => {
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
        const rows = page.locator('#rm_print_characters_block .character_select');
        await expect(rows).toHaveCount(0);

        const editDescription = description => saveDescription(page, avatar, description);

        await editDescription(term);
        await expect(rows).toHaveCount(1);
        await expect(rows).toContainText(name);
        await editDescription('Changed');
        await expect(rows).toHaveCount(0);
    });

    test('syncs and re-queries the visible page once with a search term', async ({ page }) => {
        await setSearchTerm(page, log, 'zq');
        const from = log.queries.length;
        const changesBefore = log.changes;

        await sendStreamMessage(page, {});
        await expect.poll(() => log.changes, { timeout: CHANGE_DEBOUNCE_TIMEOUT_MS }).toBeGreaterThan(changesBefore);
        await waitForQuiet(log);

        expect(pageQueries(log, from)).toEqual([{ search: 'zq', pageSize: expect.any(Number), page: 1, fav: undefined }]);
        expect(topSearchQueries(log, from)).toEqual([]);
    });

    test('syncs and reprints the page without a search term', async ({ page }) => {
        const from = log.queries.length;
        const changesBefore = log.changes;

        await sendStreamMessage(page, {});
        await expect.poll(() => pageQueries(log, from).length, { timeout: CHANGE_DEBOUNCE_TIMEOUT_MS }).toBe(1);
        await waitForQuiet(log);

        expect(log.changes).toBeGreaterThan(changesBefore);
        expect(pageQueries(log, from)).toHaveLength(1);
        expect(topSearchQueries(log, from)).toEqual([]);
    });

    test('syncs while hidden and fetches the page once on return with a search term', async ({ page }) => {
        await setSearchTerm(page, log, 'zq');
        await page.locator('#rm_button_create').click();
        await expect.poll(() => listShowing(page)).toBe(false);
        const from = log.queries.length;
        const changesBefore = log.changes;

        await sendStreamMessage(page, {});
        await expect.poll(() => log.changes, { timeout: CHANGE_DEBOUNCE_TIMEOUT_MS }).toBeGreaterThan(changesBefore);
        await waitForQuiet(log);
        expect(log.queries.slice(from)).toEqual([]);
        const changesSynced = log.changes;

        await page.locator('#rm_button_back').click();
        await expect.poll(() => pageQueries(log, from).length).toBe(1);
        await waitForQuiet(log);

        expect(log.changes).toBe(changesSynced);
        expect(pageQueries(log, from)).toEqual([{ search: 'zq', pageSize: expect.any(Number), page: 1, fav: undefined }]);
        expect(topSearchQueries(log, from)).toEqual([]);
    });
});

test.describe('character list becoming visible', () => {
    /** @type {Awaited<ReturnType<typeof instrument>>} */
    let log;

    test.beforeEach(async ({ page }) => {
        log = await instrument(page);
        await page.setViewportSize({ width: 1400, height: 900 });
        await testSetup.awaitST({ page });
        await awaitAppReady(page);
        await openCharacterManagementDrawer(page);
        await expect.poll(() => listShowing(page)).toBe(true);
        // The mocked stream ends after its session frame, so the page reconnects once and syncs after the debounce
        await waitForQuiet(log, CHANGE_DEBOUNCE_TIMEOUT_MS);
    });

    async function coverList(page) {
        await coverListWithCharacterInfo(page);
        await waitForQuiet(log);
    }

    async function expectOnePageQueryOnly(page, from, changesBefore) {
        await expect.poll(() => listShowing(page)).toBe(true);
        await expect.poll(() => pageQueries(log, from).length).toBe(1);
        await waitForQuiet(log);
        expect(pageQueries(log, from)).toHaveLength(1);
        expect(topSearchQueries(log, from)).toEqual([]);
        expect(log.changes).toBe(changesBefore);
    }

    test('handles a change message at once while partly covered by character info', async ({ page }) => {
        await setStackedDrawers(page, true);
        await page.locator('#rm_button_create').click();
        await expect.poll(() => page.locator('#char-info-panel').evaluate(el => el.classList.contains('openDrawer'))).toBe(true);
        await waitForQuiet(log);
        expect(await listShowing(page)).toBe(true);
        await expect(page.locator('#right-nav-panel')).toHaveAttribute('data-stack-cut', 'true');
        const changesBefore = log.changes;

        await sendStreamMessage(page, {});

        await expect.poll(() => log.changes, { timeout: CHANGE_DEBOUNCE_TIMEOUT_MS }).toBeGreaterThan(changesBefore);
    });

    test('re-queries the visible page once when the covering panel closes', async ({ page }) => {
        await coverList(page);
        const from = log.queries.length;
        const changesBefore = log.changes;

        await page.locator('#charInfoDrawerIcon').click();

        await expectOnePageQueryOnly(page, from, changesBefore);
    });

    test('re-queries the visible page once when brought to the front while covered', async ({ page }) => {
        await coverList(page);
        const from = log.queries.length;
        const changesBefore = log.changes;

        await page.locator('#rightNavDrawerIcon').click();

        await expectOnePageQueryOnly(page, from, changesBefore);
    });

    test('re-queries the visible page once when its drawer opens', async ({ page }) => {
        await page.locator('#rightNavDrawerIcon').click();
        await expect.poll(() => listShowing(page)).toBe(false);
        await waitForQuiet(log);
        const from = log.queries.length;
        const changesBefore = log.changes;

        await page.locator('#rightNavDrawerIcon').click();

        await expectOnePageQueryOnly(page, from, changesBefore);
    });

    test('sends nothing when brought to the front while visible', async ({ page }) => {
        const from = log.queries.length;
        const changesBefore = log.changes;

        await page.evaluate(async () => {
            const { frontDrawer } = await import('/script.js');
            frontDrawer('right-nav-panel');
        });
        await waitForQuiet(log);

        expect(log.queries.slice(from)).toEqual([]);
        expect(log.changes).toBe(changesBefore);
    });

    test('syncs while covered and fetches the page once on uncover after a change message', async ({ page }) => {
        await coverList(page);
        const from = log.queries.length;
        const changesBefore = log.changes;
        await sendStreamMessage(page, {});
        await expect.poll(() => log.changes, { timeout: CHANGE_DEBOUNCE_TIMEOUT_MS }).toBeGreaterThan(changesBefore);
        await waitForQuiet(log);
        expect(log.queries.slice(from)).toEqual([]);
        const changesSynced = log.changes;

        await page.locator('#charInfoDrawerIcon').click();
        await expect.poll(() => pageQueries(log, from).length).toBe(1);
        await waitForQuiet(log);

        expect(log.changes).toBe(changesSynced);
        expect(pageQueries(log, from)).toHaveLength(1);
        expect(topSearchQueries(log, from)).toEqual([]);
    });

    test('fetches the page once when uncovered before a change message\'s sync', async ({ page }) => {
        await coverList(page);
        const from = log.queries.length;
        await sendStreamMessage(page, {});
        await page.locator('#charInfoDrawerIcon').click();
        await expect.poll(() => pageQueries(log, from).length).toBe(1);
        await waitForQuiet(log, CHANGE_DEBOUNCE_TIMEOUT_MS);

        expect(pageQueries(log, from)).toHaveLength(1);
        expect(topSearchQueries(log, from)).toEqual([]);
    });

});

test.describe('visible page re-render', () => {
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
        return page.locator('#rm_print_characters_block').evaluate(el => el.scrollTop);
    }

    /**
     * @param {import('@playwright/test').Page} page
     * @param {string} term
     */
    async function showSearchResults(page, term) {
        await setSearchTerm(page, log, term);
        await expect(page.locator('#rm_print_characters_block .character_select')).toHaveCount(CHARACTER_COUNT);
    }

    /**
     * @param {import('@playwright/test').Page} page
     */
    async function scrollList(page) {
        await page.locator('#rm_print_characters_block').evaluate((el, top) => { el.scrollTop = top; }, SCROLLED_TO);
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
        await openCharacterManagementDrawer(page);
        await expect.poll(() => listShowing(page)).toBe(true);
        await waitForQuiet(log);
        await showSearchResults(page, term);
        await scrollList(page);
        const from = log.queries.length;
        const changesBefore = log.changes;

        await sendStreamMessage(page, {});
        await expect.poll(() => log.changes, { timeout: CHANGE_DEBOUNCE_TIMEOUT_MS }).toBeGreaterThan(changesBefore);
        await waitForQuiet(log);

        expect(pageQueries(log, from)).toHaveLength(1);
        expect(await listScrollTop(page)).toBe(SCROLLED_TO);
    });

    test('keeps scroll position on refreshCharacterListCurrentPage()', async ({ page }) => {
        const term = 'Scrollkeep';
        await createCharacters(page, term);
        await page.reload();
        await awaitAppReady(page);
        await openCharacterManagementDrawer(page);
        await expect.poll(() => listShowing(page)).toBe(true);
        await waitForQuiet(log);
        await showSearchResults(page, term);
        await scrollList(page);
        const from = log.queries.length;

        expect(await page.evaluate(async () => {
            const { refreshCharacterListCurrentPage } = await import('/scripts/character-list.js');
            return refreshCharacterListCurrentPage();
        })).toBe(true);
        await waitForQuiet(log);

        expect(pageQueries(log, from)).toHaveLength(1);
        expect(await listScrollTop(page)).toBe(SCROLLED_TO);
    });
});

test.describe('background refresh', () => {
    const CHARACTER_COUNT = 30;
    const PAGE_SIZE = 10;
    const SCROLLED_TO = 100;

    /** @type {Awaited<ReturnType<typeof instrument>>} */
    let log;
    let term;
    /** @type {string[]} */
    let avatars;

    const listPageQueries = (from) => pageQueries(log, from).filter(q => q.pageSize === PAGE_SIZE);
    const listScrollTop = page => page.locator('#rm_print_characters_block').evaluate(el => el.scrollTop);
    /** @returns {Promise<string | null>} the row at the top of the list's view */
    const topRow = page => page.locator('#rm_print_characters_block').evaluate((list) => {
        const top = list.getBoundingClientRect().top + list.clientTop;
        return [...list.querySelectorAll('[data-search-result-id]')].find(r => r.getBoundingClientRect().bottom > top)?.getAttribute('data-search-result-id') ?? null;
    });
    /** @type {string | null} */
    let scrolledTo = null;
    const currentPage = page => page.evaluate(async () => (await import('/scripts/new-ui-page.js')).newUi().characterBrowser.view().page);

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
            const { viewStorage } = await import('/scripts/view-state.js');
            viewStorage.setItem('Characters_PerPage', String(size));
            return created;
        }, { term, count: CHARACTER_COUNT, size: PAGE_SIZE });
        await page.reload();
        await awaitAppReady(page);
        await openCharacterManagementDrawer(page);
        await expect.poll(() => listShowing(page)).toBe(true);
        await waitForQuiet(log);
    });

    async function searchCreated(page) {
        await setSearchTerm(page, log, term);
        await expect.poll(() => page.locator('#rm_print_characters_block .character_select').count()).toBeGreaterThanOrEqual(PAGE_SIZE);
    }

    async function toPage2Scrolled(page) {
        await page.evaluate(async () => (await import('/scripts/character-list.js')).goToCharacterListPage(2));
        await waitForQuiet(log);
        expect(await currentPage(page)).toBe(2);
        const listSize = () => page.locator('#rm_print_characters_block').evaluate(el => `${el.clientHeight}:${el.scrollHeight}`);
        await expect.poll(async () => {
            const before = await listSize();
            await page.waitForTimeout(100);
            return before === await listSize();
        }).toBe(true);
        await page.locator('#rm_print_characters_block').evaluate((el, top) => { el.scrollTop = top; }, SCROLLED_TO);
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

    async function coverList(page) {
        await coverListWithCharacterInfo(page);
        await waitForQuiet(log);
    }

    async function uncoverList(page) {
        await page.locator('#charInfoDrawerIcon').click();
        await expect.poll(() => listShowing(page)).toBe(true);
    }

    async function duplicateFirstRow(page) {
        await page.evaluate(async () => {
            const avatar = document.querySelector('#rm_print_characters_block .character_select[data-avatar]').getAttribute('data-avatar');
            const { duplicateCharacter } = await import('/script.js');
            await duplicateCharacter({ avatar, silent: true });
        });
    }

    test('keeps page and scroll on a change message with a search term', async ({ page }) => {
        await searchCreated(page);
        const from = await toPage2Scrolled(page);
        const changesBefore = log.changes;

        await sendStreamMessage(page, {});
        await expect.poll(() => log.changes, { timeout: CHANGE_DEBOUNCE_TIMEOUT_MS }).toBeGreaterThan(changesBefore);
        await expect.poll(() => listPageQueries(from).length).toBeGreaterThan(0);
        await waitForQuiet(log);

        await expectPage2Cached(page, from);
    });

    test('keeps page and scroll when the change stream reopens after an error', async ({ page }) => {
        const from = await toPage2Scrolled(page);
        const changesBefore = log.changes;

        await fireStreamEvents(page, ['error', 'open']);
        await expect.poll(() => log.changes, { timeout: CHANGE_DEBOUNCE_TIMEOUT_MS }).toBeGreaterThan(changesBefore);
        await expect.poll(() => listPageQueries(from).length).toBeGreaterThan(0);
        await waitForQuiet(log);

        await expectPage2Cached(page, from);
    });

    test('keeps page and scroll when the list becomes visible with a sync pending', async ({ page }) => {
        const from = await toPage2Scrolled(page);
        await coverList(page);
        const changesBefore = log.changes;
        await sendStreamMessage(page, {});
        await waitForQuiet(log);
        expect(log.changes).toBe(changesBefore);

        await uncoverList(page);
        await expect.poll(() => log.changes).toBeGreaterThan(changesBefore);
        await expect.poll(() => listPageQueries(from).length).toBeGreaterThan(0);
        await waitForQuiet(log);

        await expectPage2Cached(page, from);
    });

    test('keeps page and scroll when the list becomes visible with no sync pending', async ({ page }) => {
        const from = await toPage2Scrolled(page);
        await coverList(page);
        const changesBefore = log.changes;

        await uncoverList(page);
        await expect.poll(() => listPageQueries(from).length).toBeGreaterThan(0);
        await waitForQuiet(log);

        expect(log.changes).toBe(changesBefore);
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
            const { entitiesFilter } = await import('/scripts/character-list.js');
            const { FILTER_TYPES } = await import('/scripts/filters.js');
            const { selected, excluded } = entitiesFilter.getFilterData(FILTER_TYPES.TAG);
            entitiesFilter.setFilterData(FILTER_TYPES.TAG, { selected, excluded: [...excluded, staleTagId] }, true);
        }, staleTagId);
        const changesBefore = log.changes;

        await fireStreamEvents(page, ['error', 'open']);
        await expect.poll(() => log.changes, { timeout: CHANGE_DEBOUNCE_TIMEOUT_MS }).toBeGreaterThan(changesBefore);
        await expect.poll(() => listPageQueries(from).length).toBeGreaterThan(0);
        await waitForQuiet(log);

        expect(await page.evaluate(async () => {
            const { entitiesFilter } = await import('/scripts/character-list.js');
            const { FILTER_TYPES } = await import('/scripts/filters.js');
            return entitiesFilter.getFilterData(FILTER_TYPES.TAG).excluded;
        })).not.toContain(staleTagId);
        await expectPage2Cached(page, from);
    });

    test('keeps page and scroll when the row style changes', async ({ page }) => {
        const from = await toPage2Scrolled(page);

        await page.evaluate(() => {
            const select = window['$']('#aux_field');
            select.val(select.val() === 'creator' ? 'character_version' : 'creator').trigger('change');
        });
        await expect.poll(() => listPageQueries(from).length).toBeGreaterThan(0);
        await waitForQuiet(log);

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

        await page.evaluate(async ({ avatar, name }) => {
            const { importTags, tag_import_setting } = await import('/scripts/tags.js');
            await importTags({ avatar, name, tags: ['Keeptag'] }, { importSetting: tag_import_setting.ALL, suppressSuccessToast: true });
        }, { avatar: avatars[0], name: `${term} 00` });
        await expect.poll(() => listPageQueries(from).length).toBeGreaterThan(0);
        await waitForQuiet(log);

        await expectPage2Cached(page, from);
    });

    test.describe('when the user changes the query', () => {
        async function expectPage1Top(page) {
            expect(await currentPage(page)).toBe(1);
            expect(await listScrollTop(page)).toBe(0);
        }

        test('resets to the top of page 1 on a search term change', async ({ page }) => {
            await searchCreated(page);
            await page.locator('#character_search_bar').fill('');
            await expect.poll(() => page.evaluate(async () => {
                const { hasActiveCharacterSearch } = await import('/scripts/character-list.js');
                return hasActiveCharacterSearch();
            })).toBe(false);
            await waitForQuiet(log);
            const from = await toPage2Scrolled(page);

            await page.locator('#character_search_bar').fill(term);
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

            await page.locator('#rm_characters_block .rm_tag_filter .tag[id="1"]').click();
            await waitForQuiet(log);

            expect(await page.evaluate(async () => {
                const { entitiesFilter } = await import('/scripts/character-list.js');
                const { FILTER_TYPES } = await import('/scripts/filters.js');
                return entitiesFilter.getFilterData(FILTER_TYPES.FAV);
            })).toBe('SELECTED');
            await expectPage1Top(page);
        });

        test('resets to the top of page 1 on a sort change', async ({ page }) => {
            const from = await toPage2Scrolled(page);

            await page.evaluate(async () => {
                const { getCharacterView, setCharacterSort } = await import('/scripts/character-list.js');
                const sort = getCharacterView().sort;
                setCharacterSort(sort.field === 'name' && sort.order === 'desc' ? 'name:asc' : 'name:desc');
            });
            await expect.poll(() => listPageQueries(from).length).toBeGreaterThan(0);
            await waitForQuiet(log);

            await expectPage1Top(page);
        });
    });
});

function disconnectedNotice(page) {
    return page.locator('#toast-container .toast-warning .toast-message', { hasText: 'Live updates are disconnected' });
}

/**
 * @param {import('@playwright/test').Page} page
 * @param {('error'|'open')[]} types
 */
async function fireStreamEvents(page, types) {
    await page.evaluate((types) => {
        const streams = window['__changeStreams'].filter(s => new URL(s.url).pathname === '/api/characters/changes/stream');
        if (!streams.length) throw new Error('no /changes/stream EventSource');
        const stream = streams.at(-1);
        for (const type of types) {
            const handler = stream[`on${type}`];
            if (handler) handler.call(stream, new Event(type));
        }
    }, types);
}

test.describe('change stream reconnection', () => {
    /** @type {Awaited<ReturnType<typeof instrument>>} */
    let log;

    async function bootWithListShowing(page) {
        await testSetup.awaitST({ page });
        await awaitAppReady(page);
        await openCharacterManagementDrawer(page);
        await expect.poll(() => listShowing(page)).toBe(true);
        await waitForQuiet(log);
    }

    test.describe('after an error', () => {
        test.beforeEach(async ({ page }) => {
            log = await instrument(page);
            await bootWithListShowing(page);
        });

        test('syncs and reprints the page when the list is visible', async ({ page }) => {
            const from = log.queries.length;
            const changesBefore = log.changes;

            await fireStreamEvents(page, ['error', 'open']);
            await expect.poll(() => pageQueries(log, from).length, { timeout: CHANGE_DEBOUNCE_TIMEOUT_MS }).toBe(1);
            await waitForQuiet(log);

            expect(log.changes).toBeGreaterThan(changesBefore);
            expect(pageQueries(log, from)).toHaveLength(1);
            expect(topSearchQueries(log, from)).toEqual([]);
        });

        test('syncs while the list is covered and fetches the page once on uncover', async ({ page }) => {
            await coverListWithCharacterInfo(page);
            await waitForQuiet(log);
            const from = log.queries.length;
            const changesBefore = log.changes;

            await fireStreamEvents(page, ['error', 'open']);
            await expect.poll(() => log.changes, { timeout: CHANGE_DEBOUNCE_TIMEOUT_MS }).toBeGreaterThan(changesBefore);
            await waitForQuiet(log);
            expect(log.queries.slice(from)).toEqual([]);
            const changesSynced = log.changes;

            await page.locator('#charInfoDrawerIcon').click();
            await expect.poll(() => pageQueries(log, from).length).toBe(1);
            await waitForQuiet(log);

            expect(log.changes).toBe(changesSynced);
            expect(pageQueries(log, from)).toHaveLength(1);
            expect(topSearchQueries(log, from)).toEqual([]);
        });
    });

    test('sends nothing on an open without a prior error', async ({ page }) => {
        log = await instrument(page);
        await page.unroute(STREAM_ROUTE);
        await bootWithListShowing(page);
        const from = log.queries.length;
        const changesBefore = log.changes;

        await fireStreamEvents(page, ['open']);
        await waitForQuiet(log, CHANGE_DEBOUNCE_TIMEOUT_MS);

        expect(log.queries.slice(from)).toEqual([]);
        expect(log.changes).toBe(changesBefore);
    });

    test('rebuilds a closed stream with backoff and a notice after 10s', async ({ page }) => {
        test.setTimeout(90000);
        log = await instrument(page);
        log.streamRetry = 1000;
        await bootWithListShowing(page);
        log.streamStatus = 500;
        log.streamRetry = 86400000;
        const from = log.streamRequests.length;
        const since = () => log.streamRequests.slice(from);

        await expect.poll(() => since().length, { timeout: 30000 }).toBe(4);
        await expect(disconnectedNotice(page)).toHaveCount(1, { timeout: 30000 });
        const changesBefore = log.changes;
        log.streamStatus = 200;

        await expect.poll(() => since().length, { timeout: 30000 }).toBe(5);
        await expect(disconnectedNotice(page)).toHaveCount(0);
        await expect.poll(() => log.changes, { timeout: CHANGE_DEBOUNCE_TIMEOUT_MS }).toBeGreaterThan(changesBefore);

        const requests = since();
        expect(requests.map(r => r.status)).toEqual([500, 500, 500, 500, 200]);
        expect(requests.map(r => r.notices)).toEqual([0, 0, 0, 0, 1]);
        const gaps = requests.slice(1).map((r, i) => r.at - requests[i].at);
        [1000, 2000, 4000, 8000].forEach((least, i) => expect(gaps[i]).toBeGreaterThanOrEqual(least));

        const { events, notice } = await page.evaluate(() => ({ events: window['__streamEvents'], notice: window['__notice'] }));
        const failures = events.filter(e => e.type === 'error' && e.readyState === EVENT_SOURCE_CLOSED);
        expect(failures).toHaveLength(4);
        const lastOpen = events.filter(e => e.type === 'open' && e.at < failures[0].at).at(-1);
        const down = events.find(e => e.type === 'error' && e.at > lastOpen.at);
        const reopen = events.find(e => e.type === 'open' && e.at > failures[3].at);
        expect(notice.addedAt - down.at).toBeGreaterThanOrEqual(10000);
        expect(notice.addedAt).toBeLessThan(reopen.at);
        expect(notice.removedAt).toBeGreaterThanOrEqual(reopen.at);
    });

    test('shows the notice after 10s of browser reconnecting', async ({ page }) => {
        test.setTimeout(90000);
        log = await instrument(page);
        await bootWithListShowing(page);

        await expect(disconnectedNotice(page)).toHaveCount(1, { timeout: 30000 });
        const { events, notice } = await page.evaluate(() => ({ events: window['__streamEvents'], notice: window['__notice'] }));
        const steady = [['create', EVENT_SOURCE_CONNECTING], ['open', EVENT_SOURCE_OPEN], ['error', EVENT_SOURCE_CONNECTING]];
        expect(events.map(e => [e.type, e.readyState])).toEqual([...steady, ...steady]);
        expect(notice.addedAt - events[5].at).toBeGreaterThanOrEqual(10000);

        await fireStreamEvents(page, ['open']);
        await expect(disconnectedNotice(page)).toHaveCount(0);
        expect(log.streamRequests).toHaveLength(2);
    });

});
