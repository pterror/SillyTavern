import { openGroupById } from './group-chats.js';
import { characters, charactersStore, this_avatar } from './character-store.js';
import { getGroupAvatarView, applyCachedGroupChanges } from './group-chats.js';
import { groupsStore, cacheGroup } from './group-store.js';
import { auxiliaryField } from './power-user.js';
import { normalizeFav } from './hash-utils.js';
import { debounce, delay } from './utils.js';
import { debounce_timeout } from './constants.js';
import {
    printListTagFilters, inlineTagView, applyTagsOnCharacterSelect, applyTagsOnGroupSelect,
    searchTagsByName, readTagsForIds, tagQuerySortField, characterTagFilterUi, watchTagFilterBar,
} from './tags.js';
import { tagFetchStamp, isFetchedTagIdsCurrent, heldTagIdsRead } from './tag-fetch-stamps.js';
import { FILTER_STATES, FILTER_TYPES, FilterHelper, isFilterState } from './filters.js';
import { characterRepository, buildCharacterQuery, isInvalidSortFieldError, normalizeQueryRow } from './character-repository.js';
import { cleanRanges, parseSearchText, sameView, serializeSearchText, viewToQueryState, canonicalSearchField, SEARCH_FIELDS, RANGE_FIELDS } from './character-view.js';
import { createSavedViews } from './saved-views.js';
import { searchReadDivider } from './search-read-progress.js';
import { getRandomSortSeed, rerollRandomSortSeed } from './random-sort.js';
import { t } from './i18n.js';
import { takePersonaChanges } from './personas.js';
import { Popup } from './popup.js';
import { schemaOf } from './setting-schemas.js';
import { listPlaceOf, placeInView, placeRow, placeScrollTop } from './list-place.js';
import { event_types, eventSource } from './events.js';
import { getRequestHeaders } from './request-headers.js';
import { characterThumbnail, per_page_default, selectCharacterByAvatar, bulkSelectionFor } from '../script.js';
import { addNameStyles } from './names.js';
import { LIST_NAME_STYLES } from './name-scopes.js';
import { newUi } from './new-ui-page.js';

/** @type {debounce_timeout} */
export const DEFAULT_PRINT_TIMEOUT = debounce_timeout.quick;

/** @type {('rows'|'total')[]} */
const PAGE_WANT = ['rows', 'total'];
const HOTSWAP_FAVS_LIMIT = 25;
const FIND_PAGE_CHUNK_SIZE = 1000;
/** Which of `newUi().characterActions` a click on a character is. Nothing else relies on it. */
const CHARACTER_CLICK = 'character.lastPoint';

const fieldLabels = { name: 'Name', tag: 'Tag name', creator: 'Creator', description: 'Description', personality: 'Personality', scenario: 'Scenario', greeting: 'Greeting', alternate: 'Other greetings', example: 'Example messages', notes: 'Creator\'s notes', member: 'Group member', id: 'Group id' };
const rangeLabels = { create_date: 'Created', date_last_chat: 'Last chat', chat_size: 'Chat history size', data_size: 'Card length' };

/**
 * Built-in sorts, offered after a list's own `sorts`. `search` (relevance) is only offered while searching.
 * @returns {{ value: string, field: string, order: string, rule: string | undefined, label: string,
 *   search: boolean }[]}
 */
function characterSorts() {
    return [
        ['search', 'desc', t`Search`], ['name', 'asc', t`A-Z`], ['name', 'desc', t`Z-A`],
        ['create_date', 'desc', t`Newest`], ['create_date', 'asc', t`Oldest`], ['fav', 'desc', t`Favorites`, 'boolean'],
        ['date_last_chat', 'desc', t`Recent`],
        ['chat_size', 'desc', t`Most chats`], ['chat_size', 'asc', t`Least chats`],
        ['data_size', 'desc', t`Most tokens`], ['data_size', 'asc', t`Least tokens`], ['name', 'random', t`Random`],
    ].map(([field, order, label, rule]) => ({
        value: `${field}:${order}`, field, order, rule, label, search: field === 'search',
    }));
}

/**
 * @typedef {object} Entity
 * @property {Character|Group|import('./scripts/tags.js').Tag|import('./query-hashes-binary.js').LeadRow|*} item
 * @property {string|number} id
 * @property {'character'|'group'|'tag'|'folder'} type
 * @property {Entity[]?} [entities=null]
 * @property {number|string?} [hidden=null]
 * @property {number|string?} [total=null]
 * @property {boolean?} [isUseless=null]
 */

/**
 * @typedef {object} CharacterListPageContext
 * @property {{ filter: object, sort: object|undefined } | null} query
 * @property {string} queryKey
 * @property {number} pageOffset
 * @property {number} total
 * @property {boolean} totalApprox
 */

/**
 * Mount points for a list's controls and rows. `searchButton` toggles `searchForm`. `bulk` is omitted when the list
 * has no bulk selection.
 * @typedef {object} CharacterListHosts
 * @property {HTMLElement} rows
 * @property {HTMLElement} pagination
 * @property {HTMLElement} search
 * @property {HTMLElement} sort
 * @property {HTMLElement} saved
 * @property {HTMLElement} tagFilters
 * @property {HTMLElement} folderBreadcrumbs
 * @property {HTMLElement} [bulk]
 * @property {HTMLElement} [searchForm]
 * @property {HTMLElement} [searchButton]
 */

/**
 * @typedef {object} CharacterListOptions
 * @property {import('./view-state.js').ViewHandle} view view settings for this list's session
 * @property {string} [idPrefix] prefix for control element ids, so lists mounted at once don't collide
 * @property {() => boolean} [showing] false while hidden: no rows are marked read and the list refreshes when shown
 *   again. Default: the rows element is connected and laid out.
 * @property {(favs: any[]) => void} [showFavs] renders the favorites strip; favorites aren't queried without it
 * @property {(grid: boolean) => void} [showGrid] toggles grid layout
 * @property {string} [label] noun used in messages ("the characters to add to a group"); default: the character list
 * @property {() => Pick<import('./character-repository.js').CharacterQueryFilter, 'ids' | 'excludeIds'>} [scope]
 *   restricts the query; read on every query. Default: the whole library.
 * @property {boolean} [groups] include groups and the group filter; default true
 * @property {boolean} [folders] lead with folder rows and list a closed folder's characters only inside it; default
 *   true. Without them every character in scope is a row.
 * @property {ListSort[]} [sorts] client-side sorts, offered before the built-in ones
 * @property {string} [nameStyles] name style key; default LIST_NAME_STYLES
 * @property {false | ListBulkAction[]} [bulk] replaces the default bulk actions (favorite, tag, duplicate, persona,
 *   delete); false disables bulk selection
 * @property {'browser' | 'group'} [rows] row template: character browser, or group editor rows with `rowAction`
 * @property {(entity: Entity) => Record<string, unknown>} [rowFields] extra row fields beyond the character's own
 *   (e.g. member state)
 * @property {(id: string, action: string) => Promise<void>} [rowAction] handler for 'group' rows' actions
 * @property {{ sizes: number[], label: string, size: number }} [pageSizes] page size options, control label and
 *   default size; default: the character list's
 * @property {string} [searchLabel] accessible name of the search box
 */

/**
 * Client-side sort: the list fetches all rows sorted by name, then sorts and pages them locally. Folder rows stay
 * first.
 * @typedef {object} ListSort
 * @property {string} field value stored in view setting `sort_field` (always with order `asc`)
 * @property {string} label
 * @property {(a: Entity, b: Entity) => number} compare
 */

/**
 * @typedef {object} ListBulkAction
 * @property {string} id command id is `characters.bulk.<id>`
 * @property {string} label
 * @property {string} icon Font Awesome class
 * @property {(avatars: string[]) => Promise<void>} run called once per page of selected avatars
 */

/** @type {Set<CharacterList>} */
const lists = new Set();

/** @returns {CharacterList[]} */
export function characterLists() {
    return [...lists];
}

/**
 * @param {FilterHelper} filterHelper
 * @returns {CharacterList | undefined} the list using `filterHelper`
 */
export function characterListOf(filterHelper) {
    return [...lists].find(list => list.filter === filterHelper);
}

/** @param {Entity} entity */
function rowKey(entity) {
    return `${entity.type}:${entity.id}`;
}

function arraysHaveSameMembers(a, b) {
    const setA = new Set(Array.isArray(a) ? a : []);
    const setB = new Set(Array.isArray(b) ? b : []);
    if (setA.size !== setB.size) return false;
    for (const x of setA) {
        if (!setB.has(x)) return false;
    }
    return true;
}

/**
 * @param {Entity} entity
 * @returns {boolean}
 */
function isUncachedRow(entity) {
    if (entity.type === 'character') return !charactersStore.has(String(entity.id));
    if (entity.type === 'group') return !groupsStore.has(String(entity.id));
    return false;
}

/**
 * @param {FILTER_STATES[keyof FILTER_STATES]|string} state
 * @returns {boolean|undefined}
 */
function triStateToBoolean(state) {
    if (isFilterState(state, FILTER_STATES.SELECTED)) return true;
    if (isFilterState(state, FILTER_STATES.EXCLUDED)) return false;
    return undefined;
}

/**
 * @param {boolean|undefined} value
 * @returns {string}
 */
function booleanToTriState(value) {
    if (value === true) return FILTER_STATES.SELECTED.key;
    if (value === false) return FILTER_STATES.EXCLUDED.key;
    return FILTER_STATES.UNDEFINED.key;
}

/**
 * @param {number|string|undefined} total
 * @returns {boolean}
 */
function isApproxTotal(total) {
    return typeof total === 'string' && total.startsWith('~');
}

/** Default bulk action id -> BulkEditOverlay method name. */
const BULK_HANDLERS = Object.freeze({
    favorite: 'handleContextMenuFavorite', tag: 'handleContextMenuTag', duplicate: 'handleContextMenuDuplicate',
    persona: 'handleContextMenuPersona', delete: 'handleContextMenuDelete',
});

/** @type {WeakSet<CharacterList>} lists refreshed when last shown and not known to be hidden since */
const listsShowing = new WeakSet();

/**
 * Creates a paged character list. Search, filters, sort, page, scroll place, saved view and selection persist in
 * `view`. Used by Characters page tabs and the group editor, each per session; call mount() with its hosts.
 * @param {CharacterListOptions} options
 */
export function createCharacterList({
    view, idPrefix = '', showing, showFavs, showGrid, label, scope, groups = true, folders = true,
    sorts: listSorts = [], nameStyles = LIST_NAME_STYLES, bulk: ownBulk, rows: rowsKind = 'browser',
    rowFields, rowAction, pageSizes, searchLabel,
}) {
    let disposed = false;
    /**
     * False until start() reads view settings. Prints before then (from syncs or other lists) are skipped, since they
     * would render page 1 and overwrite the saved place.
     */
    let viewRead = false;
    /** @type {CharacterListHosts | null} */
    let hosts = null;
    /** @type {{ dispose(): void } & Record<string, any> | null} UI handle from newUi().characterBrowser, once mounted */
    let drawn = null;
    /** @type {import('./BulkEditOverlay.js').BulkEditOverlay | null} */
    let bulkSelection = null;
    const controlId = (/** @type {string} */ name) => (idPrefix ? `${idPrefix}-${name}` : name);
    const rowsElement = () => hosts?.rows ?? null;
    const isShowing = showing ?? (() => {
        const rows = rowsElement();
        return !!rows && rows.isConnected && rows.getClientRects().length > 0;
    });

    // ----- Scroll place: the row at the top of the viewport -----

    let saveCharactersPage = 0;
    let saveCharactersTotal = 0;
    let resetListPositionOnNextPrint = false;
    /** @type {import('./list-place.js').ListPlace | null} row at the top of the viewport, as last scrolled by the user */
    let listPlace = null;
    let listPlaceRead = false;
    let pageRead = false;
    /** True until the first page is drawn; prints until then restore the saved place. */
    let resumingListPlace = true;
    const storeListPlace = debounce(() => view.set('place', listPlace ?? undefined), debounce_timeout.quick);
    /** @type {ResizeObserver | null} */
    let listResize = null;
    /** rAF id, nonzero from a resize until two frames pass without one; scrolls in that window come from layout. */
    let listLayoutMoving = 0;

    /** @param {import('./list-place.js').ListPlace | null} place */
    function setListPlace(place) {
        listPlace = place;
        storeListPlace();
    }

    /** @param {HTMLElement} list */
    function listShowsRows(list) {
        return list.clientHeight > 0 && isShowing();
    }

    /**
     * @param {HTMLElement} list
     * @returns {boolean} false if there is no place or its row isn't rendered
     */
    function showListPlace(list) {
        if (!listPlace || !listShowsRows(list)) return false;
        const row = placeRow(list, listPlace);
        if (!row) return false;
        list.scrollTop = placeScrollTop(list, row, listPlace);
        const position = Number(row.dataset.listPosition);
        if (row.dataset.searchResultId !== listPlace.row) setListPlace(placeInView(list));
        else if (position !== listPlace.position) setListPlace({ ...listPlace, position });
        return true;
    }

    /** @param {HTMLElement} list */
    function onListResize(list) {
        showListPlace(list);
        settleListLayout(list);
    }

    /**
     * After two frames without a resize, records the current viewport as the place if none is set.
     * @param {HTMLElement} list
     */
    function settleListLayout(list) {
        cancelAnimationFrame(listLayoutMoving);
        listLayoutMoving = requestAnimationFrame(() => {
            listLayoutMoving = requestAnimationFrame(() => {
                listLayoutMoving = 0;
                if (!listPlace && listShowsRows(list)) setListPlace(placeInView(list));
            });
        });
    }

    /**
     * Updates the place on user scrolls. Ignores scrolls during layout changes and scrolls that only clamp the place
     * to a shorter list.
     */
    function onListScroll() {
        const list = rowsElement();
        if (!list || !listShowsRows(list)) return;
        if (listLayoutMoving) {
            showListPlace(list);
            return;
        }
        if (listPlace) {
            const row = placeRow(list, listPlace);
            if (!row) return;
            const target = placeScrollTop(list, row, listPlace);
            const end = list.scrollHeight - list.clientHeight;
            if (Math.abs(target - list.scrollTop) < 1 || (target > end && list.scrollTop >= end - 1)) return;
        }
        const place = placeInView(list);
        if (place) setListPlace(place);
    }

    // ----- View: search, filters and sort -----

    const printDebounced = debounce(() => { void print(false); }, DEFAULT_PRINT_TIMEOUT);
    const filter = new FilterHelper(printDebounced);
    /** @type {Partial<import('./character-view.js').CharacterView> | null} search box input not yet applied */
    let pendingSearchView = null;
    const debouncedSearch = debounce(() => flushPendingSearch());
    let searchSortAvailable = false;
    let searchSortSelected = false;
    /** @type {ReturnType<typeof searchReadDivider> | null} created on the first page, after restoreView() */
    let readDivider = null;

    function flushPendingSearch() {
        const pending = pendingSearchView;
        pendingSearchView = null;
        if (pending) setView(pending, { fromSearchBox: true });
    }

    /**
     * Sort stored in view settings (never 'search'). `order` is 'random' for random sort.
     * @returns {{ field: string, order: string, rule: string | null }}
     */
    function sortKept() {
        const rule = view.get('sort_rule', null);
        // The view family's schema may set a different default (group members default to member order).
        const field = view.get('sort_field', schemaOf(view.name('sort_field'))?.default ?? 'name');
        const order = String(view.get('sort_order', 'asc'));
        return { field: String(field), order, rule: typeof rule === 'string' ? rule : null };
    }

    /**
     * @param {string} field
     * @param {string} order 'random' for a random order
     * @param {string | null | undefined} rule
     */
    function keepSort(field, order, rule) {
        view.set('sort_field', field);
        view.set('sort_order', order);
        view.set('sort_rule', rule ?? undefined);
    }

    function showViewInSearchBox() {
        const ui = listUi();
        if (!ui) return;
        const shown = pendingSearchView ?? getView();
        const kept = sortKept();
        ui.controls.showSearch({ view: shown, sort: shown.sort.field === 'search' ? 'search:desc' : kept.order === 'random' ? 'name:random' : `${kept.field}:${kept.order}`,
            searchSort: searchSortAvailable, random: kept.order === 'random' });
    }

    /** @returns {ReturnType<typeof characterSorts>} `listSorts`, then characterSorts() */
    function allSorts() {
        return [
            ...listSorts.map(sort => ({
                value: `${sort.field}:asc`, field: sort.field, order: 'asc', rule: undefined, label: sort.label,
                search: false,
            })),
            ...characterSorts(),
        ];
    }

    /** @param {string | undefined} field */
    const browserSort = field => listSorts.find(sort => sort.field === field);

    /** @param {string} value `field:order` from allSorts() */
    function setSort(value) {
        const sort = allSorts().find(sort => sort.value === value);
        if (!sort) return;
        searchSortSelected = sort.search;
        if (!sort.search) keepSort(sort.field, sort.order, sort.rule);
        resetListPositionOnNextPrint = true;
        showViewInSearchBox();
        savedViews().refresh();
        printDebounced();
    }

    function hasActiveSearch() {
        return String(filter.getFilterData(FILTER_TYPES.SEARCH) ?? '').trim().length > 0;
    }

    function verifySearchSortRule() {
        const searching = hasActiveSearch();
        if (searching && !searchSortAvailable) searchSortSelected = true;
        if (!searching) searchSortSelected = false;
        searchSortAvailable = searching;
    }

    /** @returns {'and'|'or'} */
    function readTagMode() {
        return view.get('tag_mode', 'and') === 'or' ? 'or' : 'and';
    }

    /** @returns {import('./character-view.js').CharacterView['ranges']} */
    function readRanges() {
        return cleanRanges(/** @type {any} */ (view.get('ranges')) ?? undefined);
    }

    /** @returns {string} */
    function readFolderCase() {
        const folderCase = view.get('folder_case', null);
        return typeof folderCase === 'string' && folderCase ? folderCase : 'none';
    }

    /** @param {string|null|undefined} folderCase */
    function writeFolderCase(folderCase) {
        const value = folderCase || 'none';
        if (readFolderCase() === value) return;
        view.set('folder_case', value === 'none' ? undefined : value);
    }

    /** @param {import('./character-view.js').CharacterView['ranges']} ranges */
    function writeRanges(ranges) {
        const clean = cleanRanges(ranges);
        if (JSON.stringify(readRanges() ?? null) === JSON.stringify(clean ?? null)) return;
        view.set('ranges', clean ?? undefined);
    }

    /** @param {'and'|'or'} mode */
    function writeTagMode(mode) {
        if (readTagMode() !== mode) view.set('tag_mode', mode);
    }

    /**
     * Saves the FilterHelper-held parts of the view (search, tag, favorites and group filters) to view settings. The
     * other parts are saved as they change.
     * @param {import('./character-view.js').CharacterView} current
     */
    function keepView(current) {
        view.set('search', serializeSearchText(current) || undefined);
        view.set('search_sort', searchSortSelected || undefined);
        const filters = {
            selected: [...current.tags.include],
            excluded: [...current.tags.exclude],
            ...(current.fav === undefined ? {} : { favorites: current.fav ? 'SELECTED' : 'EXCLUDED' }),
            ...(current.group === undefined ? {} : { groups: current.group ? 'SELECTED' : 'EXCLUDED' }),
        };
        const any = filters.selected.length || filters.excluded.length || current.fav !== undefined || current.group !== undefined;
        view.set('tag_filters', any ? filters : undefined);
    }

    /** Loads search and filters from view settings into `filter`, and restores the bulk selection. */
    function restoreView() {
        const search = view.get('search', '');
        filter.setFilterData(FILTER_TYPES.SEARCH, typeof search === 'string' ? search : '', true);
        restoreTagFilters();
        searchSortSelected = view.get('search_sort') === true && hasActiveSearch();
        searchSortAvailable = hasActiveSearch();
        bulk().restore();
    }

    function restoreTagFilters() {
        const kept = /** @type {any} */ (view.get('tag_filters', null));
        const ids = (/** @type {unknown} */ list) => (Array.isArray(list) ? list.filter(id => typeof id === 'string') : []);
        filter.setFilterData(FILTER_TYPES.TAG, { selected: ids(kept?.selected), excluded: ids(kept?.excluded) }, true);
        const tri = (/** @type {unknown} */ state) => (state === 'SELECTED' || state === 'EXCLUDED' ? state : FILTER_STATES.UNDEFINED.key);
        filter.setFilterData(FILTER_TYPES.FAV, tri(kept?.favorites), true);
        filter.setFilterData(FILTER_TYPES.GROUP, groups ? tri(kept?.groups) : FILTER_STATES.UNDEFINED.key, true);
    }

    /** @returns {import('./character-view.js').CharacterView} */
    function getView() {
        const tagFilterData = filter.getFilterData(FILTER_TYPES.TAG) ?? { selected: [], excluded: [] };
        const { text, conditions } = parseSearchText(filter.getFilterData(FILTER_TYPES.SEARCH) ?? '');
        const isSearchSort = hasActiveSearch() && searchSortSelected;
        const kept = sortKept();
        /** @type {{ field: string, order: 'asc'|'desc', seed?: number }} */
        const listSort = kept.order === 'random'
            ? { field: 'random', order: 'asc', seed: getRandomSortSeed(view.store, 'random_seed') }
            : { field: kept.field, order: kept.order === 'desc' ? 'desc' : 'asc' };
        /** @type {import('./character-view.js').CharacterViewSort} */
        const sort = isSearchSort ? { field: 'search', order: 'asc', tie: listSort } : listSort;
        return {
            text,
            conditions,
            tags: {
                include: [...(tagFilterData.selected ?? [])],
                exclude: [...(tagFilterData.excluded ?? [])],
                mode: readTagMode(),
            },
            ranges: readRanges(),
            fav: triStateToBoolean(filter.getFilterData(FILTER_TYPES.FAV)),
            group: groups ? triStateToBoolean(filter.getFilterData(FILTER_TYPES.GROUP)) : undefined,
            sort,
            folderCase: readFolderCase(),
        };
    }

    /**
     * @param {Partial<import('./character-view.js').CharacterView>} changes
     * @param {object} [options]
     * @param {boolean} [options.fromSearchBox]
     */
    function setView(changes, { fromSearchBox = false } = {}) {
        const current = getView();
        const pending = fromSearchBox ? null : pendingSearchView;
        if (!fromSearchBox) pendingSearchView = null;
        const next = { ...current, ...pending, ...changes };
        if (sameView(current, next)) return;

        filter.setFilterData(FILTER_TYPES.SEARCH, serializeSearchText(next), true);
        filter.setFilterData(FILTER_TYPES.TAG, { selected: [...next.tags.include], excluded: [...next.tags.exclude] }, true);
        writeTagMode(next.tags.mode === 'or' ? 'or' : 'and');
        writeRanges(next.ranges);
        writeFolderCase(next.folderCase);
        filter.setFilterData(FILTER_TYPES.FAV, booleanToTriState(next.fav), true);
        filter.setFilterData(FILTER_TYPES.GROUP, booleanToTriState(groups ? next.group : undefined), true);
        if (JSON.stringify(current.sort) !== JSON.stringify(next.sort)) {
            searchSortSelected = next.sort.field === 'search';
            if (!searchSortSelected) {
                const random = next.sort.field === 'random';
                keepSort(random ? 'name' : next.sort.field, random ? 'random' : next.sort.order, next.sort.field === 'fav' ? 'boolean' : undefined);
            }
        }
        resetListPositionOnNextPrint = true;
        if (!fromSearchBox) showViewInSearchBox();
        savedViews().refresh();
        printDebounced();
    }

    /**
     * Applies a user filter change (e.g. a tag chip), flushing pending search box input first.
     * @param {string} filterType
     * @param {any} data
     */
    function setFilterFromUser(filterType, data) {
        if (pendingSearchView !== null) flushPendingSearch();
        if (JSON.stringify(filter.getFilterData(filterType)) !== JSON.stringify(data)) resetListPositionOnNextPrint = true;
        filter.setFilterData(filterType, data);
    }

    /**
     * Builds the query for `shown`. Groups are excluded with `group: false` rather than by omitting `includeGroups`,
     * which folder rows need. For a client-side sort, the server sorts by name and the ListSort is returned as `order`.
     * @param {import('./character-view.js').CharacterView} shown
     * @returns {{ filter: import('./character-repository.js').CharacterQueryFilter,
     *   sort: import('./character-repository.js').CharacterQuerySort | undefined, order?: ListSort }}
     */
    function listQuery(shown) {
        const state = viewToQueryState(shown, { includeGroups: true });
        const order = browserSort(state.sortField);
        const byName = { field: 'name', order: 'asc' };
        const query = buildCharacterQuery({
            ...state,
            ...(groups ? {} : { group: false }),
            ...(folders ? {} : { folder: undefined }),
            ...(order ? { sortField: byName.field, sortOrder: byName.order } : {}),
            ...(state.sortTie && browserSort(state.sortTie.field) ? { sortTie: byName } : {}),
            folderOrder: tagQuerySortField(),
        });
        Object.assign(query.filter, scope?.());
        return order ? { ...query, order } : query;
    }

    /**
     * @param {boolean} fallback
     * @returns {import('./character-repository.js').FavsQuery}
     */
    function hotswapQuery(fallback) {
        const kept = browserSort(sortKept().field) ? { field: 'name', order: 'asc' } : sortKept();
        const isRandom = kept.order === 'random';
        const { filter: favFilter, sort } = buildCharacterQuery({
            fav: true,
            includeGroups: true,
            searchTerm: filter.getFilterData(FILTER_TYPES.SEARCH) || '',
            sortField: isRandom ? 'random' : kept.field,
            sortOrder: kept.order === 'desc' ? 'desc' : 'asc',
            randomSeed: isRandom ? getRandomSortSeed(view.store, 'random_seed') : undefined,
        });
        return { filter: favFilter, sort: fallback ? fallbackSort(favFilter) : sort, pageSize: HOTSWAP_FAVS_LIMIT };
    }

    // ----- Page -----

    let listPageSize = 25;
    let activeListQuery = null;
    let listRequest = 0;
    let pageFetchesInFlight = 0;
    let visibleRefreshPending = false;
    let serverPagedList = false;
    /** @type {Entity[]} */
    let renderedPageEntities = [];
    /** @type {import('./query-hashes-binary.js').ShownFolder | null} the folder the shown page lists */
    let shownFolder = null;
    /** @type {CharacterListPageContext} */
    let listPageContext = { query: null, queryKey: '', pageOffset: 0, total: 0, totalApprox: false };

    /** @returns {(import('/ui/entry.js').NewUi['characterBrowser']) | null} null until mounted */
    function listUi() {
        return /** @type {any} */ (drawn);
    }

    function pageSize() {
        return Number(view.get('page_size', 0)) || pageSizes?.size || per_page_default;
    }

    function replaceRenderedCharacterEntity(id, character) {
        renderedPageEntities = renderedPageEntities.map(entity =>
            entity.type === 'character' && entity.id === id ? characterToEntity(character) : entity);
    }

    /** @param {string} id */
    function updateRow(id) {
        const character = charactersStore.get(id);
        if (!character || !renderedPageEntities.some(entity => entity.type === 'character' && entity.id === id)) return false;
        replaceRenderedCharacterEntity(id, character);
        void drawRows();
        return true;
    }

    /** @param {string} id */
    function removeRow(id) {
        if (!renderedPageEntities.some(entity => entity.type === 'character' && entity.id === id)) return false;
        renderedPageEntities = renderedPageEntities.filter(entity => !(entity.type === 'character' && entity.id === id));
        void drawRows();
        return true;
    }

    /** @returns {Map<string, string[]>} tag ids of rendered rows not in charactersStore/groupsStore, by id */
    function uncachedRowTagIds() {
        /** @type {Map<string, string[]>} */
        const found = new Map();
        for (const entity of renderedPageEntities) {
            if (!isUncachedRow(entity)) continue;
            found.set(String(entity.id), Array.isArray(entity.item?.tag_ids) ? entity.item.tag_ids : []);
        }
        return found;
    }

    /**
     * @param {string} key
     * @param {string[]} tagIds
     * @param {number} fetchStamp
     */
    function setUncachedRowTagIds(key, tagIds, fetchStamp) {
        let changed = false;
        renderedPageEntities = renderedPageEntities.map((entity) => {
            if ((entity.type !== 'character' && entity.type !== 'group') || String(entity.id) !== key) return entity;
            const item = { ...entity.item, tag_ids: [...tagIds], tagFetchStamp: fetchStamp };
            changed = true;
            return entity.type === 'group' ? groupToEntity(item) : characterToEntity(item);
        });
        if (changed) void drawRows();
    }

    function refreshCurrentPage() {
        if (!serverPagedList || !listUi()) return false;
        void loadPage(saveCharactersPage || 1, listPageSize, { keepScroll: true });
        return true;
    }

    function onVisible() {
        if (!isShowing()) return;
        listsShowing.add(list);
        if (pageFetchesInFlight > 0) {
            visibleRefreshPending = true;
            return;
        }
        if (!serverPagedList) return;
        refreshCurrentPage();
    }

    const refreshSaved = debounce(() => onVisible(), 100);

    /** @param {boolean} [fullRefresh] reset to page 1, scrolled to top */
    async function print(fullRefresh = false) {
        if (disposed || !viewRead || !listUi()) return;
        if (!listPlaceRead) {
            listPlaceRead = true;
            listPlace = listPlaceOf(view.get('place', null));
        }
        if (!pageRead) {
            pageRead = true;
            saveCharactersPage = Number(view.get('page', 1)) || 1;
        }
        const resumed = resumingListPlace ? listPlace : null;
        const reset = !resumed && (fullRefresh || resetListPositionOnNextPrint);
        resetListPositionOnNextPrint = false;
        if (reset) saveCharactersPage = 1;
        verifySearchSortRule();
        const current = getView();
        keepView(current);
        showViewInSearchBox();
        savedViews().refresh();
        printListTagFilters(list);
        applyTagsOnCharacterSelect();
        applyTagsOnGroupSelect();
        listPageSize = pageSize();
        activeListQuery = listQuery(current);
        serverPagedList = true;
        const page = resumed ? Math.floor(resumed.position / listPageSize) + 1 : saveCharactersPage || 1;
        await loadPage(page, listPageSize, { reset, keepScroll: resumed !== null });
    }

    /**
     * The repository owns caching, query pins and onFresh callbacks; Solid owns the DOM.
     * With `keepScroll`, or when reloading the same page, the scroll place is kept. If the place's row moved to another
     * page of the same query and `follow` is set, that page is loaded instead.
     */
    async function loadPage(page, size, { reset = false, keepScroll = false, follow = true } = {}) {
        const rows = rowsElement();
        if (!activeListQuery || !listUi() || !rows || disposed) return;
        const request = ++listRequest;
        const query = activeListQuery;
        const oldPage = saveCharactersPage || 1;
        const top = rows.scrollTop;
        const bottom = top + rows.clientHeight >= rows.scrollHeight - 1;
        const scrollTo = reset ? 'top' : keepScroll || page === oldPage ? 'place' : page > oldPage && bottom ? 'top' : page < oldPage && top <= 1 ? 'bottom' : top;
        let fresh = null;
        let committed = false;
        let resolvedSort = query.sort;
        const commit = async (result, preserveScroll = false) => {
            if (request !== listRequest || query !== activeListQuery) return;
            const scroll = preserveScroll ? 'place' : scrollTo;
            const keptTop = preserveScroll ? rows.scrollTop : top;
            const answered = Array.isArray(result.rows) ? result.rows : [];
            const total = Number(String(result.total ?? 0).replace(/^~/, ''));
            saveCharactersTotal = Number.isFinite(total) ? total : 0;
            const last = Math.max(1, Math.ceil(saveCharactersTotal / size));
            if (page > last && answered.length === 0) {
                await loadPage(last, size, { keepScroll: true });
                return;
            }
            saveCharactersPage = page;
            view.set('page', page === 1 ? undefined : page);
            listPageSize = size;
            renderedPageEntities = answered.map(queryRowToEntity);
            shownFolder = result.folder ?? null;
            listPageContext = {
                query: { filter: query.filter, sort: resolvedSort },
                queryKey: JSON.stringify({ filter: query.filter, sort: resolvedSort }),
                pageOffset: (page - 1) * size,
                total: saveCharactersTotal,
                totalApprox: isApproxTotal(result.total),
            };
            if (result.favs) showFavs?.(result.favs);
            if (result.nameStyles) addNameStyles(nameStyles, result.nameStyles);
            await drawRows();
            if (request !== listRequest) return;
            readDivider ??= searchReadDivider(view.store, isShowing, () => t`↑ Unread ↑`);
            readDivider(rows, listPageContext.queryKey, listPageContext.pageOffset);
            if (scroll === 'place' && listPlace) {
                const { row } = listPlace;
                if (follow && !renderedPageEntities.some(entity => rowKey(entity) === row)) {
                    const found = await findPage(entity => rowKey(entity) === row, size);
                    if (request !== listRequest) return;
                    if (found > 0 && found !== page) {
                        await loadPage(found, size, { keepScroll: true, follow: false });
                        return;
                    }
                }
                if (!showListPlace(rows) && listShowsRows(rows)) {
                    rows.scrollTop = keptTop;
                    setListPlace(placeInView(rows) ?? listPlace);
                }
            } else {
                rows.scrollTop = scroll === 'bottom' ? rows.scrollHeight : scroll === 'top' ? 0 : scroll === 'place' ? keptTop : scroll;
                setListPlace(null);
                settleListLayout(rows);
            }
            bulk().onPageLoad();
            await eventSource.emit(event_types.CHARACTER_PAGE_LOADED, list);
        };
        pageFetchesInFlight++;
        listUi()?.loading(true);
        try {
            const fromServer = trySort => characterRepository.query(query.filter, trySort, page, size, PAGE_WANT, {
                ...(showFavs ? { favs: hotswapQuery(trySort !== query.sort) } : {}), draws: nameStyles,
                onFresh: result => {
                    if (request !== listRequest || query !== activeListQuery) return;
                    fresh = result;
                    if (committed) void commit(result, true).catch(error => console.error('[characters] fresh page:', error));
                },
            });
            const sortedPage = await queryWithSortFallback(query.filter, query.sort,
                trySort => (query.order ? browserSortedPage(query, trySort, page, size) : fromServer(trySort)));
            resolvedSort = sortedPage.sort;
            await commit(fresh ?? sortedPage.result);
            committed = true;
        } catch (error) {
            if (request === listRequest) listUi()?.loading(false, error.message ?? String(error));
            console.error('[characters] page query:', error);
        } finally {
            pageFetchesInFlight--;
            if (pageFetchesInFlight === 0 && visibleRefreshPending) {
                visibleRefreshPending = false;
                onVisible();
            }
        }
    }

    /** @param {number} page */
    function goToPage(page) {
        return loadPage(page, listPageSize);
    }

    /**
     * Fetches all rows for a client-side sort and sorts them with `query.order`; folder rows stay first.
     * @param {ReturnType<typeof listQuery>} query
     * @param {import('./character-repository.js').CharacterQuerySort | undefined} sort
     * @returns {Promise<{ rows: any[], folder: import('./query-hashes-binary.js').ShownFolder | undefined }>}
     */
    async function browserSortedRows(query, sort) {
        const rows = [];
        let folder;
        for (let chunk = 1; ; chunk++) {
            const result = await characterRepository.query(query.filter, sort, chunk, FIND_PAGE_CHUNK_SIZE, ['rows'], {
                draws: nameStyles,
            });
            if (result.nameStyles) addNameStyles(nameStyles, result.nameStyles);
            folder ??= result.folder;
            const answered = result.rows ?? [];
            rows.push(...answered);
            if (answered.length < FIND_PAGE_CHUNK_SIZE) break;
        }
        const order = /** @type {ListSort} */ (query.order);
        const entities = rows.map(row => ({ row, entity: queryRowToEntity(row) }));
        const folders = entities.filter(({ entity }) => entity.type === 'folder');
        const rest = entities.filter(({ entity }) => entity.type !== 'folder')
            .sort((a, b) => order.compare(a.entity, b.entity));
        return { rows: [...folders, ...rest].map(({ row }) => row), folder };
    }

    /**
     * One page of browserSortedRows(), shaped like a repository query result.
     * @param {ReturnType<typeof listQuery>} query
     * @param {import('./character-repository.js').CharacterQuerySort | undefined} sort
     * @param {number} page
     * @param {number} size
     * @returns {Promise<import('./character-repository.js').CharacterQueryResult>}
     */
    async function browserSortedPage(query, sort, page, size) {
        const { rows, folder } = await browserSortedRows(query, sort);
        return { rows: rows.slice((page - 1) * size, page * size), total: rows.length, rev: 0, ...(folder ? { folder } : {}) };
    }

    function browserRow(entity, index) {
        const item = entity.item;
        const group = entity.type === 'group';
        const folder = entity.type === 'folder';
        const members = group ? (item.members ?? []).map(id => charactersStore.get(id)).filter(Boolean) : [];
        const name = String(item.name ?? '');
        const resident = group ? groupsStore.get(String(entity.id)) : charactersStore.get(String(entity.id));
        const current = group || isFetchedTagIdsCurrent(String(entity.id), item.tagFetchStamp);
        const ids = current && Array.isArray(item.tag_ids) ? item.tag_ids : resident?.tag_ids ?? [];
        if (!folder && !group && current && resident && !arraysHaveSameMembers(resident.tag_ids, ids)) {
            charactersStore.update(String(entity.id), { tag_ids: ids });
            heldTagIdsRead(String(entity.id), item.tagFetchStamp);
        }
        return {
            id: `${entity.type}:${entity.id}`, entity: String(entity.id), type: entity.type,
            name, thing: String(item.thing ?? ''), image: folder || group || item.damaged ? '' : characterThumbnail(item),
            ...(item.damaged ? { damaged: true } : {}),
            favorite: normalizeFav(item.fav),
            description: String(item.data?.creator_notes ?? ''), version: String(item.data?.character_version ?? ''),
            creator: String(item.data?.creator ?? ''), auxiliary: auxiliaryField(),
            filename: !folder && !group ? item.avatar : '',
            position: listPageContext.pageOffset + index,
            ...(folder && item.open === true ? { open: true } : {}),
            count: folder ? `${item.countApprox ? '~' : ''}${item.count ?? 0}` : group ? `${members.length} ${members.length === 1 ? t`character` : t`characters`}` : '',
            tags: folder ? [] : inlineTagView(ids, filter), groupAvatar: group || (folder && (item.members ?? []).length > 0) ? getGroupAvatarView(item) : undefined,
            members: members.map(member => ({ thing: String(member.thing ?? ''), text: member.name, labelKind: 'name' })),
            ...rowFields?.(entity),
        };
    }

    async function drawRows() {
        const ui = listUi();
        if (!ui) return;
        await ui.show({ rows: renderedPageEntities.map(browserRow), page: saveCharactersPage || 1,
            size: listPageSize, total: saveCharactersTotal, approximate: listPageContext.totalApprox,
            ...(shownFolder ? { folder: { name: shownFolder.name, thing: shownFolder.thing } } : {}) });
        const rows = rowsElement();
        if (!listResize || !rows) return;
        listResize.disconnect();
        listResize.observe(rows);
        for (const row of rows.querySelectorAll('[data-search-result-id]')) listResize.observe(row);
    }

    /**
     * @param {(entity: Entity) => boolean} isEntity
     * @param {number} size
     * @returns {Promise<number>} 1-based page of the first match, or -1
     */
    async function findPage(isEntity, size) {
        const query = listQuery(getView());
        if (query.order) {
            const { rows } = await browserSortedRows(query, query.sort);
            const index = rows.findIndex(row => isEntity(queryRowToEntity(row)));
            return index === -1 ? -1 : Math.floor(index / size) + 1;
        }
        const { filter: queryFilter, sort: requestedSort } = query;
        let sort = requestedSort;
        for (let chunk = 1; ; chunk++) {
            const sortedPage = await queryWithSortFallback(queryFilter, sort,
                trySort => characterRepository.query(queryFilter, trySort, chunk, FIND_PAGE_CHUNK_SIZE, ['rows']));
            sort = sortedPage.sort;
            const rows = sortedPage.result.rows ?? [];
            const index = rows.findIndex(row => isEntity(queryRowToEntity(row)));
            if (index !== -1) return Math.floor(((chunk - 1) * FIND_PAGE_CHUNK_SIZE + index) / size) + 1;
            if (rows.length < FIND_PAGE_CHUNK_SIZE) return -1;
        }
    }

    /**
     * Loads the page of the first row matching `isEntity`, scrolls it into view and makes it the place.
     * @param {(entity: Entity) => boolean} isEntity
     * @returns {Promise<HTMLElement | null>} null if no row matches or it isn't rendered
     */
    async function reveal(isEntity) {
        const page = await findPage(isEntity, listPageSize);
        if (page === -1 || disposed) return null;
        await loadPage(page, listPageSize, { keepScroll: true, follow: false });
        const rows = rowsElement();
        const entity = renderedPageEntities.find(isEntity);
        const row = entity && rows?.querySelector(`[data-search-result-id="${CSS.escape(rowKey(entity))}"]`);
        if (!(row instanceof HTMLElement) || !rows) return null;
        row.scrollIntoView({ block: 'nearest' });
        if (listShowsRows(rows)) setListPlace(placeInView(rows));
        return row;
    }

    // ----- Saved views and folders -----

    /**
     * @param {string} id
     * @param {import('./character-view.js').CharacterView | null} pinned
     */
    async function pinSavedViewPage(id, pinned) {
        const owner = `view:${id}`;
        if (!pinned) {
            await characterRepository.unpinPages(owner);
            return;
        }
        const { filter: pinnedFilter, sort } = listQuery(pinned);
        await characterRepository.pinPage(owner, pinnedFilter, sort, 1, pageSize(), PAGE_WANT);
    }

    /** @type {ReturnType<typeof createSavedViews> | null} */
    let savedViewsMade = null;
    /** Lazily created. */
    const savedViews = () => savedViewsMade ??= createSavedViews({
        getView,
        setView: shown => setView(shown),
        sameView,
        headers: () => getRequestHeaders(),
        storage: view.store,
        translate: t,
        folders: {
            list: readOpenFolderPage,
            get: id => readFolder(id, 'OPEN'),
        },
        pinView: (id, pinned) => void pinSavedViewPage(id, pinned),
        publish: state => listUi()?.controls.showSaved(state),
    });
    /** @type {(() => void) | null} */
    let unwatchTagBar = null;

    /** Resets `folderCase` to 'none' if the shown folder is no longer a folder. */
    async function leaveMissingFolderCase() {
        const folderCase = getView().folderCase;
        if (folderCase === 'none') return;
        const folder = await readFolder(folderCase, null);
        if (folder === null && getView().folderCase === folderCase) setView({ folderCase: 'none' });
    }

    // ----- Bulk selection, tag bar, search form and grid -----

    /** @returns {import('./BulkEditOverlay.js').BulkEditOverlay} */
    function bulk() {
        bulkSelection ??= bulkSelectionFor(list);
        return bulkSelection;
    }

    /** @param {boolean} shown */
    function showSearchForm(shown) {
        if (!hosts?.searchForm || !hosts.searchButton) return;
        $(hosts.searchForm).toggle(shown);
        $(hosts.searchButton).toggleClass('active', shown);
    }

    function onSearchButton() {
        if (!hosts?.searchForm) return;
        const shown = !$(hosts.searchForm).is(':visible');
        showSearchForm(shown);
        view.set('search_form_visible', shown);
        if (shown) document.getElementById(controlId('character_search_bar'))?.focus();
    }

    const onPageHide = () => flushPendingSearch();

    /**
     * Stores `given` as the hosts and returns the callbacks the mounted UI calls.
     * @param {CharacterListHosts} given
     */
    function ports(given) {
        hosts = given;
        const rows = given.rows;
        // Scroll place is tracked by the top row; native scroll anchoring would anchor to a different node.
        rows.style.overflowAnchor = 'none';
        rows.addEventListener('scroll', onListScroll, { passive: true });
        listResize = new ResizeObserver(() => onListResize(rows));
        listResize.observe(rows);
        given.searchButton?.addEventListener('click', onSearchButton);
        window.addEventListener('pagehide', onPageHide);
        const tagUi = characterTagFilterUi(list);
        return {
            actions: {
                mode(selecting) { selecting ? bulk().selectState() : bulk().browseState(); },
                all: () => bulk().toggleSelectAll(),
                toggle: (id, position, shift) => bulk().toggleCharacter(id, position, shift),
                async activate(type, id, permanent = false) {
                    if (type === 'folder') { setView({ folderCase: id }); return; }
                    if (type === 'group') {
                        const item = renderedPageEntities.find(row => row.type === 'group' && String(row.id) === id)?.item;
                        if (item) cacheGroup(item);
                        await openGroupById(id, { preview: !permanent });
                    } else {
                        const character = renderedPageEntities.find(row => row.type === 'character' && String(row.id) === id)?.item?.id;
                        if (character === undefined) {
                            await selectCharacterByAvatar(id, { preview: !permanent });
                            return;
                        }
                        const failure = await newUi().characterActions(CHARACTER_CLICK, String(character), { preview: !permanent });
                        if (failure !== null) toastr.error(failure);
                    }
                },
                async bulk(action) {
                    const own = ownBulk ? ownBulk.find(each => each.id === action) : undefined;
                    if (own) await bulk().runOnSelected(own.run);
                    else if (ownBulk === undefined) await bulk()[BULK_HANDLERS[action]]();
                },
            },
            ...(ownBulk ? { bulkActions: ownBulk.map(({ id, label, icon }) => ({ id, label, icon })) } : {}),
            rowsKind,
            ...(rowAction ? { rowAction } : {}),
            ...(pageSizes ? { pageSizes: { sizes: pageSizes.sizes, label: pageSizes.label } } : {}),
            controls: {
                change(changed, typing) {
                    if (typing) {
                        pendingSearchView = changed;
                        debouncedSearch();
                    } else {
                        pendingSearchView = null;
                        setView(changed, { fromSearchBox: true });
                        showViewInSearchBox();
                    }
                },
                token(raw) {
                    if (!raw.endsWith(' ')) return null;
                    const text = raw.slice(0, -1);
                    const match = text.match(/(?:^|\s)(-)?([A-Za-z][A-Za-z0-9_]*):("[^"]*"|\S+)$/);
                    const field = match ? canonicalSearchField(match[2]) : null;
                    return match && field ? { text: text.slice(0, match.index), condition: { field, op: match[1] ? 'not_contains' : 'contains', value: match[3] } } : null;
                },
                searchTags: async term => {
                    const page = await searchTagsByName(term); return page ? page.rows.map(tag => ({ id: String(tag.id), name: String(tag.name), thing: tag.thing })) : null;
                },
                tagNames: async ids => {
                    const tagLookup = await readTagsForIds(ids); if (!tagLookup) return null;
                    return ids.map(id => { const tag = tagLookup.tags.get(id); return { id, name: tag ? String(tag.name) : '', thing: tag?.thing, deleted: tagLookup.gone.has(id), canonicalId: tag?.id }; });
                },
                sort: setSort,
                reroll() { rerollRandomSortSeed(view.store, 'random_seed'); void print(true); },
                sorts: allSorts(),
                ...(searchLabel ? { searchLabel } : {}),
                fields: Object.entries(SEARCH_FIELDS).map(([value, aliases]) => ({ value, aliases: [...aliases], label: fieldLabels[value] ?? value })),
                ranges: Object.entries(RANGE_FIELDS).map(([field, { unit }]) => ({ field, unit, label: rangeLabels[field] ?? field })),
                tagAction: tagUi.activate, moreTags: tagUi.more, removeFolder: tagUi.removeFolder, clearFolders: tagUi.clearFolders, saved: savedViews().ports,
            },
            old: {
                page: goToPage,
                leaveFolder: () => setView({ folderCase: 'none' }),
                async size(size) {
                    view.set('page_size', Number(size));
                    await loadPage(1, size, { reset: true });
                },
            },
        };
    }

    const list = {
        view,
        filter,
        idPrefix,
        label,
        groups,
        /** null until mounted */
        ui: listUi,
        rowsElement,
        tagFiltersElement: () => hosts?.tagFilters ?? null,
        bulk,
        print,
        printDebounced,
        refreshCurrentPage,
        goToPage,
        findPage,
        reveal,
        getView,
        setView,
        setSort,
        setFilterFromUser,
        refreshSearchControls: showViewInSearchBox,
        hasActiveSearch,
        pageContext: () => listPageContext,
        rows: () => renderedPageEntities,
        pageSize,
        updateRow,
        removeRow,
        uncachedRowTagIds,
        setUncachedRowTagIds,
        redraw: () => void drawRows(),
        resetPositionOnNextPrint() { resetListPositionOnNextPrint = true; },
        showing: isShowing,
        onVisible,
        /** Updates the row now, then re-queries the page, since the edit may change filtering or order. */
        saved(id) {
            updateRow(id);
            refreshSaved();
        },
        fetchMark: () => listRequest,
        /** @param {number} mark from `fetchMark` */
        fetchedSince: mark => listRequest !== mark,
        /** Tag bar state not persisted in view settings: whether it shows all tags or only the first few. */
        tagBar: { expanded: false },
        tagBarShown: () => view.get('tag_bar_shown', false) === true,
        /** @param {boolean} shown */
        setTagBarShown(shown) { view.set('tag_bar_shown', shown); },
        /** Callbacks for tag folder navigation. */
        folders: {
            /** @param {string} folderCase */
            show: folderCase => setView({ folderCase }),
            read: () => getView().folderCase,
            /** Call when folders may have been added, removed, retyped, renamed or reordered. */
            listChanged: () => {
                printDebounced();
                void leaveMissingFolderCase();
            },
            /** @param {string} tagId true if the tag is the shown folder or rendered as a folder row */
            shows: tagId => getView().folderCase === tagId || renderedPageEntities.some(entity => entity.type === 'folder' && entity.id === tagId),
        },
        grid: () => view.get('grid', true) !== false,
        showGrid: () => showGrid?.(view.get('grid', true) !== false),
        toggleGrid() {
            view.set('grid', view.get('grid', true) === false);
            showGrid?.(view.get('grid', true) !== false);
        },
        savedViews,
        ports,
        /**
         * Restores search, filters, selection and saved view from view settings. Call before the first print.
         */
        restore() {
            restoreView();
            savedViews().apply();
        },
        /** Call after the first page is drawn: stops place restoring and loads the saved view from the server. */
        async ready() {
            resumingListPlace = false;
            showSearchForm(view.get('search_form_visible', false) === true);
            void leaveMissingFolderCase();
            await savedViews().restore();
        },
        /**
         * Mounts the list's controls and rows into `given`, scoped to the view's session.
         * @param {CharacterListHosts} given
         * @param {{ region?: HTMLElement }} [where] element containing the whole list, where bulk commands apply;
         *   default: the rows' parent
         */
        mount(given, { region } = {}) {
            const givenPorts = ports(given);
            const where = { idPrefix, ...(view.session === undefined ? {} : { session: view.session }) };
            if (region) Object.assign(where, { region });
            drawn = newUi().characterLists.mount({ ...given, ...givenPorts }, where);
            unwatchTagBar = watchTagFilterBar(given.tagFilters);
            showViewInSearchBox();
            savedViews().refresh();
            printListTagFilters(list);
        },
        /**
         * Reads view settings and draws the first page; call after mount(). Session views are refreshed from the server
         * first; the legacy page's view settings already load with the page settings.
         */
        async start() {
            if (view.session !== undefined) await view.refresh();
            viewRead = true;
            list.restore();
            showGrid?.(list.grid());
            await print(false);
            await list.ready();
        },
        dispose() {
            disposed = true;
            lists.delete(list);
            window.removeEventListener('pagehide', onPageHide);
            flushPendingSearch();
            hosts?.rows.removeEventListener('scroll', onListScroll);
            hosts?.searchButton?.removeEventListener('click', onSearchButton);
            listResize?.disconnect();
            readDivider?.dispose();
            savedViewsMade?.dispose();
            unwatchTagBar?.();
            drawn?.dispose();
            drawn = null;
        },
    };
    lists.add(list);
    return list;
}

/** @typedef {ReturnType<typeof createCharacterList>} CharacterList */

/**
 * Debounced reprint of every list at its current page and place. Uses each list's own debounce, so overlapping calls
 * print once.
 */
export function printCharactersDebounced() {
    for (const list of characterLists()) list.printDebounced();
}

/** @param {boolean} [fullRefresh] reset each list to page 1, scrolled to top */
export async function printCharacters(fullRefresh = false) {
    await Promise.all(characterLists().map(list => list.print(fullRefresh)));
}

/**
 * @param {FilterHelper} filterHelper
 * @param {string} filterType
 * @param {any} data
 */
export function setFilterDataFromUser(filterHelper, filterType, data) {
    const list = characterListOf(filterHelper);
    if (list) list.setFilterFromUser(filterType, data);
    else filterHelper.setFilterData(filterType, data);
}

export function refreshCharacterSearchControls() {
    for (const list of characterLists()) list.refreshSearchControls();
}

/** @param {string} id */
export function updateCharacterListRow(id) {
    let shown = false;
    for (const list of characterLists()) shown = list.updateRow(id) || shown;
    return shown;
}

/**
 * Finish a successful character write. Re-query because an edit can change search
 * membership, ordering, counts and favorites, even when its row isn't on this page.
 * Hidden lists are refreshed when shown.
 * @param {Character} character
 * @returns {Promise<void>}
 */
export function characterSaved(character) {
    for (const list of characterLists()) list.saved(character.avatar);
    return eventSource.emit(event_types.CHARACTER_EDITED, { detail: { character } });
}

/**
 * @returns {Map<string, string[]>} tag ids of rendered rows not in the stores, across all lists
 */
export function getUncachedRowTagIds() {
    const found = new Map();
    for (const list of characterLists()) for (const [key, ids] of list.uncachedRowTagIds()) found.set(key, ids);
    return found;
}

/**
 * @param {string} key
 * @param {string[]} tagIds
 * @param {number} fetchStamp
 */
export function setUncachedRowTagIds(key, tagIds, fetchStamp) {
    for (const list of characterLists()) list.setUncachedRowTagIds(key, tagIds, fetchStamp);
}

export function redrawUncachedRows() {
    for (const list of characterLists()) list.redraw();
}

/** @param {string} id avatar of a deleted character */
export function removeCharacterListRow(id) {
    let removed = false;
    for (const list of characterLists()) removed = list.removeRow(id) || removed;
    return removed;
}

/**
 * Reloads each list's current page at its place, for changes that may move rows between pages.
 */
export async function refreshCharacterListPages() {
    await Promise.all(characterLists().map(list => (list.refreshCurrentPage() ? undefined : list.print(false))));
}


/** Call when a drawer opens or closes: lists that became visible get onVisible(). */
export function onCharacterListsMaybeVisible() {
    for (const list of characterLists()) {
        const showing = list.showing();
        if (!showing) listsShowing.delete(list);
        else if (!listsShowing.has(list)) list.onVisible();
    }
}

/**
 * @param {Character} character
 * @param {string|number} [id]
 * @returns {Entity}
 */
export function characterToEntity(character, id) {
    return { item: character, id: id === undefined ? character?.avatar : id, type: 'character' };
}

/**
 * @param {Group} group
 * @returns {Entity}
 */
export function groupToEntity(group) {
    return { item: group, id: group.id, type: 'group' };
}

/**
 * @param {import('./scripts/tags.js').Tag} tag
 * @returns {Entity}
 */
export function tagToEntity(tag) {
    return { item: structuredClone(tag), id: tag.id, type: 'tag', entities: [] };
}

const warnedUnsupportedSorts = new Set();

/**
 * @param {string} field
 */
function warnUnsupportedSort(field) {
    if (warnedUnsupportedSorts.has(field)) return;
    warnedUnsupportedSorts.add(field);
    toastr.warning(
        t`The character list can't be sorted by "${field}". It is sorted by name instead, or by relevance while searching.`,
        t`Unsupported sort`,
    );
}

/**
 * @param {import('./character-repository.js').CharacterQueryFilter} filter
 * @returns {import('./character-repository.js').CharacterQuerySort}
 */
function fallbackSort(filter) {
    return filter.search ? { field: 'search', order: 'asc' } : { field: 'name', order: 'asc' };
}

/**
 * @template T
 * @param {import('./character-repository.js').CharacterQueryFilter} filter
 * @param {import('./character-repository.js').CharacterQuerySort|undefined} sort
 * @param {(sort: import('./character-repository.js').CharacterQuerySort|undefined) => Promise<T>} request
 * @returns {Promise<{ sort: import('./character-repository.js').CharacterQuerySort|undefined, result: T }>}
 */
export async function queryWithSortFallback(filter, sort, request) {
    if (!(sort?.field === 'search' && !filter.search)) {
        try {
            return { sort, result: await request(sort) };
        } catch (error) {
            if (!isInvalidSortFieldError(error)) throw error;
        }
    }
    warnUnsupportedSort(String(sort?.field));
    const fallback = fallbackSort(filter);
    return { sort: fallback, result: await request(fallback) };
}

/** @returns {Entity} */
function queryRowToEntity(row) {
    const { type, item } = normalizeQueryRow(row);
    if (type === 'folder') return { item, id: /** @type {any} */ (item).id, type: 'folder' };
    return type === 'group' ? groupToEntity(item) : characterToEntity(item);
}

/**
 * @param {string} term
 * @param {string | null} cursor
 * @returns {Promise<{ rows: { id: string, name: string, thing?: string }[], cursor: string | null } | null>}
 */
async function readOpenFolderPage(term, cursor) {
    const page = await searchTagsByName(term, { pageSize: 50, cursor, folderType: 'OPEN' });
    return page && { rows: page.rows.map(tag => ({ id: tag.id, name: String(tag.name), thing: tag.thing })), cursor: page.cursor };
}

/**
 * @param {string} id
 * @param {'OPEN'|'CLOSED'|null} folderType null for either
 * @returns {Promise<{ id: string, name: string, thing?: string } | null | undefined>}
 */
async function readFolder(id, folderType) {
    const tagLookup = await readTagsForIds([id]);
    if (!tagLookup) return undefined;
    const tag = tagLookup.tags.get(id);
    if (!tag || (folderType === null ? tag.folder_type !== 'OPEN' && tag.folder_type !== 'CLOSED' : tag.folder_type !== folderType)) return null;
    return { id, name: String(tag.name), thing: tag.thing };
}

/**
 * @param {string} avatarUrl
 * @returns {Promise<boolean>}
 */
export async function getOneCharacter(avatarUrl) {
    if (!charactersStore.has(avatarUrl)) {
        return false;
    }
    const fetchStamp = tagFetchStamp();
    const response = await fetch('/api/characters/get', {
        method: 'POST',
        headers: getRequestHeaders(),
        body: JSON.stringify({
            avatar_url: avatarUrl,
        }),
    });

    if (response.ok) {
        const getData = await response.json();
        getData.chat = getData.chat ? String(getData.chat) : '';
        getData.shallow = false;
        if (!isFetchedTagIdsCurrent(avatarUrl, fetchStamp)) {
            delete getData.tag_ids;
        }

        if (charactersStore.has(avatarUrl)) {
            charactersStore.update(avatarUrl, getData);
            if ('tag_ids' in getData) heldTagIdsRead(avatarUrl, fetchStamp);
            return true;
        }
    }
    return false;
}

/**
 * @param {Character|undefined} character
 * @returns {string}
 */
export function getCharacterSource(character) {
    if (!character) {
        return '';
    }

    const chubId = character.data?.extensions?.chub?.full_path;

    if (chubId) {
        return `https://chub.ai/characters/${chubId}`;
    }

    const pygmalionId = character.data?.extensions?.pygmalion_id;

    if (pygmalionId) {
        return `https://pygmalion.chat/${pygmalionId}`;
    }

    const githubRepo = character.data?.extensions?.github_repo;

    if (githubRepo) {
        return `https://github.com/${githubRepo}`;
    }

    const sourceUrl = character.data?.extensions?.source_url;

    if (sourceUrl) {
        return sourceUrl;
    }

    const risuId = character.data?.extensions?.risuai?.source;

    if (Array.isArray(risuId) && risuId.length && typeof risuId[0] === 'string' && risuId[0].startsWith('risurealm:')) {
        const realmId = risuId[0].split(':')[1];
        return `https://realm.risuai.net/character/${realmId}`;
    }

    const perchanceSlug = character.data?.extensions?.perchance_data?.slug;

    if (perchanceSlug) {
        return `https://perchance.org/ai-character-chat?data=${perchanceSlug}`;
    }

    return '';
}

/** @type {number | null} */
let changesSeq = null;

/**
 * @param {number} seq
 */
export function startLibraryChangesAt(seq) {
    if (changesSeq === null && Number.isFinite(seq)) changesSeq = seq;
}

/**
 * @param {number} sinceSeq
 * @returns {Promise<{seq: number, changes: {id: string, op: 'upsert'|'delete', type?: 'group' | 'persona', revision?: string}[], hasMore: boolean}>}
 */
async function fetchChangesPage(sinceSeq) {
    const changesResponse = await fetch('/api/characters/changes', {
        method: 'POST',
        headers: getRequestHeaders(),
        body: JSON.stringify({ sinceSeq, revisions: true }),
        signal: AbortSignal.timeout(SYNC_REQUEST_TIMEOUT_MS),
    });
    if (!changesResponse.ok) {
        throw new Error(`/api/characters/changes failed: ${changesResponse.statusText}`);
    }
    return changesResponse.json();
}

/**
 * @returns {Promise<boolean>} true if a character in charactersStore was updated or deleted
 */
async function syncCached() {
    if (changesSeq === null) return false;
    let seq = changesSeq;
    /** @type {Set<string>} */
    const upserted = new Set();
    /** @type {Set<string>} */
    const deleted = new Set();
    /** @type {Set<string>} */
    const groupsUpserted = new Set();
    /** @type {Set<string>} */
    const groupsDeleted = new Set();
    /** @type {Set<string>} */
    const personasUpserted = new Set();
    /** @type {Set<string>} */
    const personasDeleted = new Set();
    for (;;) {
        const page = await fetchChangesPage(seq);
        for (const { id, op, type, revision } of page.changes) {
            if (type === 'persona') {
                (op === 'delete' ? personasUpserted : personasDeleted).delete(id);
                (op === 'delete' ? personasDeleted : personasUpserted).add(id);
                continue;
            }
            const [store, live, gone] = type === 'group' ? [groupsStore, groupsUpserted, groupsDeleted] : [charactersStore, upserted, deleted];
            if (!store.has(id)) continue;
            if (type !== 'group' && op === 'upsert' && revision && charactersStore.get(id)?.card_revision === revision) {
                live.delete(id);
                continue;
            }
            (op === 'delete' ? live : gone).delete(id);
            (op === 'delete' ? gone : live).add(id);
        }
        seq = Math.max(seq, page.seq);
        if (!page.hasMore) break;
    }
    await applyCachedGroupChanges(groupsUpserted, groupsDeleted);
    await takePersonaChanges(personasUpserted, personasDeleted);
    if (upserted.size > 0) {
        const full = await characterRepository.readFull([...upserted]);
        for (const avatar of upserted) {
            const character = full.get(avatar);
            if (!character) deleted.add(avatar);
            else if (!character.damaged && charactersStore.has(avatar)) charactersStore.update(avatar, character);
        }
    }
    if (deleted.size > 0) {
        let kept = 0;
        for (const character of characters) {
            if (!deleted.has(character.avatar)) characters[kept++] = character;
        }
        characters.length = kept;
    }
    changesSeq = Math.max(changesSeq, seq);
    return upserted.size > 0 || deleted.size > 0;
}

const SYNC_MAX_RETRIES = 3;
const SYNC_RETRY_DELAYS_MS = [1000, 3000, 8000];

const SYNC_REQUEST_TIMEOUT_MS = 60000;

export function showCharacterSyncFailedToast() {
    toastr.error(
        t`Could not sync the character list. Check your connection and refresh the page to retry.`,
        t`Character sync failed`,
        { timeOut: 0, extendedTimeOut: 0, preventDuplicates: true },
    );
}

/**
 * @param {object} [options]
 * @param {boolean} [options.silent=false]
 * @param {boolean} [options.skipPrint=false] don't reprint any list
 * @param {boolean} [options.keepListPosition=false]
 * @param {(list: CharacterList) => boolean} [options.printIf] filter for which visible lists to reprint; default all
 */
export async function getCharacters(options = {}) {
    try {
        return await syncCharacters(options);
    } catch (error) {
        console.error('Character sync failed:', error);
        showCharacterSyncFailedToast();
    }
}

async function syncCharacters({
    silent = false, skipPrint = false, keepListPosition = false, printIf = () => true,
} = {}) {
    let lastError;
    let changed = false;
    for (let attempt = 0; attempt <= SYNC_MAX_RETRIES; attempt++) {
        try {
            changed = await syncCached();
            lastError = undefined;
            break;
        } catch (error) {
            lastError = error;
            if (attempt < SYNC_MAX_RETRIES) {
                const retryDelay = SYNC_RETRY_DELAYS_MS[attempt];
                console.warn(`Character sync failed (attempt ${attempt + 1}/${SYNC_MAX_RETRIES + 1}), retrying in ${retryDelay}ms:`, error);
                await delay(retryDelay);
            }
        }
    }

    if (changed) {
        if (silent) {
            charactersStore.reindex();
        } else {
            charactersStore.reset();
        }
    }

    if (lastError) {
        console.error(`Character sync failed after ${SYNC_MAX_RETRIES + 1} attempts, giving up:`, lastError);
        showCharacterSyncFailedToast();
        return;
    }

    if (changed && this_avatar) {
        if (charactersStore.get(this_avatar)) {
            await selectCharacterByAvatar(this_avatar, { switchMenu: false });
        } else {
            await Popup.show.text(t`ERROR: The active character is no longer available.`, t`The page will be refreshed to prevent data loss. Press "OK" to continue.`);
            return location.reload();
        }
    }

    if (skipPrint) return;
    // Hidden lists refresh in onVisible() instead.
    const printed = characterLists().filter(list => list.showing() && printIf(list));
    await Promise.all(printed.map(list => list.print(!keepListPosition)));
}
