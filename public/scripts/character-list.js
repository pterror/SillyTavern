import { openGroupById } from './group-chats.js';
import { showHotswapFavs } from './RossAscends-mods.js';
import { characters, charactersStore, this_avatar } from './character-store.js';
import { getGroupAvatarView, applyCachedGroupChanges } from './group-chats.js';
import { groupsStore, cacheGroup } from './group-store.js';
import { auxiliaryField, sortEntitiesList } from './power-user.js';
import { normalizeFav } from './hash-utils.js';
import { debounce, delay } from './utils.js';
import { debounce_timeout } from './constants.js';
import {
    filterByTagState, printListTagFilters, inlineTagView, applyTagsOnCharacterSelect, applyTagsOnGroupSelect,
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
import { viewHandle } from './view-state.js';
import { schemaOf } from './setting-schemas.js';
import { listPlaceOf, placeInView, placeRow, placeScrollTop } from './list-place.js';
import { event_types, eventSource } from './events.js';
import { getRequestHeaders } from './request-headers.js';
import { characterThumbnail, per_page_default, selectCharacterByAvatar, characterGroupOverlay } from '../script.js';
import { addNameStyles, setNameStyles } from './names.js';
import { LIST_NAME_STYLES } from './name-scopes.js';
import { newUi, newUiStarted, onceStarted } from './new-ui-page.js';

/** @type {debounce_timeout} */
export const DEFAULT_PRINT_TIMEOUT = debounce_timeout.quick;

/** @type {('rows'|'total')[]} */
const PAGE_WANT = ['rows', 'total'];
const HOTSWAP_FAVS_LIMIT = 25;
const FIND_PAGE_CHUNK_SIZE = 1000;

const fieldLabels = { name: 'Name', tag: 'Tag name', creator: 'Creator', description: 'Description', personality: 'Personality', scenario: 'Scenario', greeting: 'Greeting', alternate: 'Other greetings', example: 'Example messages', notes: 'Creator\'s notes', member: 'Group member', id: 'Group id' };
const rangeLabels = { create_date: 'Created', date_last_chat: 'Last chat', chat_size: 'Chat history size', data_size: 'Card length' };

/**
 * The sorts a list offers, as the drawer's markup lists them; read once, when the drawer is drawn.
 * @type {{ value: string, field: string, order: string, rule: string | undefined, label: string, search: boolean }[]}
 */
let characterSorts = [];

/**
 * @typedef {object} Entity
 * @property {Character|Group|import('./scripts/tags.js').Tag|import('./query-hashes-binary.js').LeadRow|*} item
 * @property {string|number} id
 * @property {'character'|'group'|'tag'|'folder'} type `folder`: an entry for a folder case (a closed folder, or "none", the rest)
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
 * Where a list is drawn: its controls' and rows' elements. `searchForm` and `searchButton`, when given, are the search
 * form the button shows and hides. A list without a bulk selection has no `bulk`.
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
 * @property {import('./view-state.js').ViewHandle} view its view settings: a key family, as a session resolves them
 * @property {string} [idPrefix] put before its controls' element ids, so that no two lists drawn at once share one;
 *   the drawer's list has none
 * @property {() => boolean} [showing] whether it is shown: a hidden list refreshes when shown, and its rows aren't read;
 *   by default, whether its rows are drawn on the page
 * @property {(favs: any[]) => void} [showFavs] draws the favorites each page comes with (the drawer's hotswap bar);
 *   none are asked for without it
 * @property {(grid: boolean) => void} [showGrid] draws the gallery's rows as a grid, or not
 * @property {boolean} [drawer] the old page's drawer list: its bulk selection is script.js's `characterGroupOverlay`
 *   and it is drawn by the page's start (`characterBrowserUi`)
 * @property {string} [label] what it lists, in messages about it ("the characters to add to a group"); the
 *   character list by default
 * @property {() => Pick<import('./character-repository.js').CharacterQueryFilter, 'ids' | 'excludeIds'>} [scope] the
 *   part of the library it lists, read at each query; all of it by default
 * @property {boolean} [groups] whether it lists groups (and offers their filter); true by default
 * @property {ListSort[]} [sorts] sorts it offers before the drawer's, ordered in the browser
 * @property {string} [nameStyles] the place its names' looks are kept under; the character list's by default
 * @property {false | ListBulkAction[]} [bulk] its bulk selection's own actions, in place of the character list's
 *   (favorite, tag, duplicate, persona, delete); false: it has no bulk selection
 * @property {'browser' | 'group'} [rows] how its rows are drawn: as the character list's, or as the group editor's,
 *   with their member actions (`rowAction`)
 * @property {(entity: Entity) => Record<string, unknown>} [rowFields] what its rows show
 *   besides a character's own fields (a member's state)
 * @property {(id: string, action: string) => Promise<void>} [rowAction]
 *   runs a row's action, for rows drawn as the group editor's
 * @property {{ sizes: number[], label: string, size: number }} [pageSizes] the page sizes it offers, what its page
 *   size control is called, and its size until one is chosen; the character list's by default
 * @property {string} [searchLabel] what its search box is called, for assistive technology
 */

/**
 * A sort a list orders in the browser: it asks for every row (sorted by name) and orders and pages them itself.
 * Folder rows stay first.
 * @typedef {object} ListSort
 * @property {string} field its value in the list's view settings (`sort_field`), in order `asc`
 * @property {string} label
 * @property {(a: Entity, b: Entity) => number} compare
 */

/**
 * An action on a list's bulk selection.
 * @typedef {object} ListBulkAction
 * @property {string} id its command's is `characters.bulk.<id>`
 * @property {string} label
 * @property {string} icon its Font Awesome class
 * @property {(avatars: string[]) => Promise<void>} run takes the selected characters, a page of them at a time
 */

/** @type {Set<CharacterList>} every list on the page, the drawer's first */
const lists = new Set();

/** @returns {CharacterList[]} every character list on the page, the drawer's first */
export function characterLists() {
    return [...lists];
}

/**
 * @param {FilterHelper} filterHelper
 * @returns {CharacterList | undefined} the list filtered by it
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

/** The bulk selection's handler of each of the character list's bulk actions. */
const BULK_HANDLERS = Object.freeze({
    favorite: 'handleContextMenuFavorite', tag: 'handleContextMenuTag', duplicate: 'handleContextMenuDuplicate',
    persona: 'handleContextMenuPersona', delete: 'handleContextMenuDelete',
});

/**
 * A character list: its view (search, filters, sort, page, place, saved view, selection) kept in its view settings,
 * the page it shows, and the controls and rows it draws. The drawer's is made here; a page tab makes its own, for its
 * session, and mounts it into its hosts.
 * @param {CharacterListOptions} options
 */
export function createCharacterList({
    view, idPrefix = '', showing, showFavs, showGrid, drawer = false, label, scope, groups = true,
    sorts: listSorts = [], nameStyles = LIST_NAME_STYLES, bulk: ownBulk, rows: rowsKind = 'browser',
    rowFields, rowAction, pageSizes, searchLabel,
}) {
    let disposed = false;
    /**
     * Whether its view settings are read: until then a print (another list's, a sync's) would draw the first page and
     * keep it as the place. The drawer's are read with the page's settings.
     */
    let viewRead = drawer;
    /** @type {CharacterListHosts | null} */
    let hosts = null;
    /** @type {{ dispose(): void } & Record<string, any> | null} what the page drew of a list it was asked to draw */
    let drawn = null;
    /** @type {import('./BulkEditOverlay.js').BulkEditOverlay | null} */
    let bulkSelection = null;
    const controlId = (/** @type {string} */ name) => (idPrefix ? `${idPrefix}-${name}` : name);
    const rowsElement = () => hosts?.rows ?? null;
    const isShowing = showing ?? (() => {
        const rows = rowsElement();
        return !!rows && rows.isConnected && rows.getClientRects().length > 0;
    });

    // ----- Its place: the row at its top, as the person left it -----

    let saveCharactersPage = 0;
    let saveCharactersTotal = 0;
    let resetListPositionOnNextPrint = false;
    /** @type {import('./list-place.js').ListPlace | null} what the list shows at its top, as the person left it */
    let listPlace = null;
    let listPlaceRead = false;
    let pageRead = false;
    /** Until the app is ready (the drawer's) or its first page is drawn, the list's prints resume the place it kept. */
    let resumingListPlace = true;
    const storeListPlace = debounce(() => view.set('place', listPlace ?? undefined), debounce_timeout.quick);
    /** @type {ResizeObserver | null} */
    let listResize = null;
    /** Set from a resize of the list or its rows until two frames pass without one: its scrolls are the layout's. */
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
     * @returns {boolean} whether the list now shows its place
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
     * Waits for two frames without a resize; then a list without a place takes what it shows as its place.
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
     * A scroll the place doesn't account for, while the layout holds still, is the person's and moves the place; one
     * that only clamps the place against a shorter list does not.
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

    // ----- Its view: search, filters and sort -----

    const printDebounced = debounce(() => { void print(false); }, DEFAULT_PRINT_TIMEOUT);
    const filter = new FilterHelper(printDebounced);
    /** @type {Partial<import('./character-view.js').CharacterView> | null} what the search box has, not yet applied */
    let pendingSearchView = null;
    const debouncedSearch = debounce(() => flushPendingSearch());
    let searchSortAvailable = false;
    let searchSortSelected = false;
    /** @type {ReturnType<typeof searchReadDivider> | null} made at its first page, once its view settings are read */
    let readDivider = null;

    function flushPendingSearch() {
        const pending = pendingSearchView;
        pendingSearchView = null;
        if (pending) setView(pending, { fromSearchBox: true });
    }

    /**
     * The list's sort as kept, apart from relevance while searching: `order` 'random' for a random order.
     * @returns {{ field: string, order: string, rule: string | null }}
     */
    function sortKept() {
        const rule = view.get('sort_rule', null);
        // A family's declaration may default to another sort than the name (the group members', to their order).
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

    /** @returns {typeof characterSorts} the sorts it offers: its own, then the drawer's */
    function allSorts() {
        return [
            ...listSorts.map(sort => ({
                value: `${sort.field}:asc`, field: sort.field, order: 'asc', rule: undefined, label: sort.label,
                search: false,
            })),
            ...characterSorts,
        ];
    }

    /** @param {string | undefined} field */
    const browserSort = field => listSorts.find(sort => sort.field === field);

    /** @param {string} value one of the sorts' values (`field:order`) */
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
     * Keeps what the filter holds of the view: its search and tag, favorites and groups filters (the rest is kept as
     * it changes).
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

    /**
     * Puts what the view settings keep of the search and filters into the filter, and takes up the selection. The
     * drawer's tag filters are put in as the tags load (tags.js), before its settings are read again.
     */
    function restoreView() {
        const search = view.get('search', '');
        filter.setFilterData(FILTER_TYPES.SEARCH, typeof search === 'string' ? search : '', true);
        if (!drawer) restoreTagFilters();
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
     * A change of the filter from the person (a tag bar's chip): what the search box has is applied first.
     * @param {string} filterType
     * @param {any} data
     */
    function setFilterFromUser(filterType, data) {
        if (pendingSearchView !== null) flushPendingSearch();
        if (JSON.stringify(filter.getFilterData(filterType)) !== JSON.stringify(data)) resetListPositionOnNextPrint = true;
        filter.setFilterData(filterType, data);
    }

    /**
     * Its query for a view. Groups are asked to be left out by `group: false`, not by leaving out `includeGroups`,
     * which folder rows need. Under a sort ordered in the browser, the server sorts by name and `order` is that sort.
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

    // ----- Its page -----

    let listPageSize = 25;
    let activeListQuery = null;
    let listRequest = 0;
    let pageFetchesInFlight = 0;
    let visibleRefreshPending = false;
    let serverPagedList = false;
    /** @type {Entity[]} */
    let renderedPageEntities = [];
    /** @type {CharacterListPageContext} */
    let listPageContext = { query: null, queryKey: '', pageOffset: 0, total: 0, totalApprox: false };

    /** @returns {(import('/ui/entry.js').NewUi['characterBrowser']) | null} the controls and rows the page drew */
    function listUi() {
        if (drawer) return newUiStarted() ? newUi().characterBrowser : null;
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

    /** @returns {Map<string, string[]>} the tags of each row drawn from a server answer, not from the held stores */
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
        if (pageFetchesInFlight > 0) {
            visibleRefreshPending = true;
            return;
        }
        if (!serverPagedList) return;
        refreshCurrentPage();
    }

    const refreshSaved = debounce(() => onVisible(), 100);

    /** @param {boolean} [fullRefresh] the first page, at its top */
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
     * The repository retains its cache, query pins and fresh-answer callbacks. Solid owns the DOM.
     * `keepScroll`, or a reload of the same page, keeps the list's place: when its row has moved to another page of the
     * same query (and `follow`), that page is loaded instead.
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
            listPageContext = {
                query: { filter: query.filter, sort: resolvedSort },
                queryKey: JSON.stringify({ filter: query.filter, sort: resolvedSort }),
                pageOffset: (page - 1) * size,
                total: saveCharactersTotal,
                totalApprox: isApproxTotal(result.total),
            };
            if (result.favs) showFavs?.(result.favs);
            if (result.nameStyles) (drawer ? setNameStyles : addNameStyles)(nameStyles, result.nameStyles);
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
     * Every row of a query under a sort ordered in the browser, in that order.
     * @param {ReturnType<typeof listQuery>} query
     * @param {import('./character-repository.js').CharacterQuerySort | undefined} sort
     */
    async function browserSortedRows(query, sort) {
        const rows = [];
        for (let chunk = 1; ; chunk++) {
            const result = await characterRepository.query(query.filter, sort, chunk, FIND_PAGE_CHUNK_SIZE, ['rows'], {
                draws: nameStyles,
            });
            if (result.nameStyles) addNameStyles(nameStyles, result.nameStyles);
            const answered = result.rows ?? [];
            rows.push(...answered);
            if (answered.length < FIND_PAGE_CHUNK_SIZE) break;
        }
        const order = /** @type {ListSort} */ (query.order);
        const entities = rows.map(row => ({ row, entity: queryRowToEntity(row) }));
        const folders = entities.filter(({ entity }) => entity.type === 'folder');
        const rest = entities.filter(({ entity }) => entity.type !== 'folder')
            .sort((a, b) => order.compare(a.entity, b.entity));
        return [...folders, ...rest].map(({ row }) => row);
    }

    /**
     * A page of a query under a sort ordered in the browser, as the repository answers one.
     * @param {ReturnType<typeof listQuery>} query
     * @param {import('./character-repository.js').CharacterQuerySort | undefined} sort
     * @param {number} page
     * @param {number} size
     * @returns {Promise<import('./character-repository.js').CharacterQueryResult>}
     */
    async function browserSortedPage(query, sort, page, size) {
        const rows = await browserSortedRows(query, sort);
        return { rows: rows.slice((page - 1) * size, page * size), total: rows.length, rev: 0 };
    }

    function browserRow(entity, index) {
        const item = entity.item;
        const group = entity.type === 'group';
        const folder = entity.type === 'folder';
        const members = group ? (item.members ?? []).map(id => charactersStore.get(id)).filter(Boolean) : [];
        const name = folder && item.id === 'none' ? t`Go back` : String(item.name ?? '');
        const resident = group ? groupsStore.get(String(entity.id)) : charactersStore.get(String(entity.id));
        const current = group || isFetchedTagIdsCurrent(String(entity.id), item.tagFetchStamp);
        const ids = current && Array.isArray(item.tag_ids) ? item.tag_ids : resident?.tag_ids ?? [];
        if (!folder && !group && current && resident && !arraysHaveSameMembers(resident.tag_ids, ids)) {
            charactersStore.update(String(entity.id), { tag_ids: ids });
            heldTagIdsRead(String(entity.id), item.tagFetchStamp);
        }
        return {
            id: `${entity.type}:${entity.id}`, entity: String(entity.id), type: entity.type,
            name, thing: String(item.thing ?? ''), image: folder || group ? '' : characterThumbnail(item),
            favorite: normalizeFav(item.fav),
            description: String(item.data?.creator_notes ?? ''), version: String(item.data?.character_version ?? ''),
            creator: String(item.data?.creator ?? ''), auxiliary: auxiliaryField(),
            filename: !folder && !group ? item.avatar : '',
            position: listPageContext.pageOffset + index,
            count: folder ? `${item.countApprox ? '~' : ''}${item.count ?? 0}` : group ? `${members.length} ${members.length === 1 ? t`character` : t`characters`}` : '',
            tags: folder ? [] : inlineTagView(ids, filter), groupAvatar: group ? getGroupAvatarView(item) : undefined,
            members: members.map(member => ({ thing: String(member.thing ?? ''), text: member.name, labelKind: 'name' })),
            ...rowFields?.(entity),
        };
    }

    async function drawRows() {
        const ui = listUi();
        if (!ui) return;
        await ui.show({ rows: renderedPageEntities.map(browserRow), page: saveCharactersPage || 1,
            size: listPageSize, total: saveCharactersTotal, approximate: listPageContext.totalApprox });
        const rows = rowsElement();
        if (!listResize || !rows) return;
        listResize.disconnect();
        listResize.observe(rows);
        for (const row of rows.querySelectorAll('[data-search-result-id]')) listResize.observe(row);
    }

    /**
     * @param {(entity: Entity) => boolean} isEntity
     * @param {number} size
     * @returns {Promise<number>} the page of the list it is on, or -1
     */
    async function findPage(isEntity, size) {
        const query = listQuery(getView());
        if (query.order) {
            const rows = await browserSortedRows(query, query.sort);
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
     * Turns to the page of the first row `isEntity` matches and scrolls the row into view, as its place.
     * @param {(entity: Entity) => boolean} isEntity
     * @returns {Promise<HTMLElement | null>} the row, or null when the list doesn't show it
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

    // ----- Its saved views and folders -----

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
    /** Made at first use: the drawer's list is made as its module loads, before the modules its picker uses are. */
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

    /** Shows the rest case when the folder whose case is shown is no longer a closed folder. */
    async function leaveMissingFolderCase() {
        const folderCase = getView().folderCase;
        if (folderCase === 'none') return;
        const folder = await readFolder(folderCase, 'CLOSED');
        if (folder === null && getView().folderCase === folderCase) setView({ folderCase: 'none' });
    }

    // ----- Its bulk selection, tag bar, search form and gallery -----

    /** @returns {import('./BulkEditOverlay.js').BulkEditOverlay} */
    function bulk() {
        bulkSelection ??= drawer ? characterGroupOverlay : characterGroupOverlay.forList(list);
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
     * Takes its hosts and answers the ports its controls and rows act through.
     * @param {CharacterListHosts} given
     */
    function ports(given) {
        hosts = given;
        const rows = given.rows;
        // The list keeps its place by the row at its top; the browser's own anchoring would move it by another node.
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
                async activate(type, id) {
                    if (type === 'folder') { setView({ folderCase: id }); return; }
                    if (type === 'group') {
                        const item = renderedPageEntities.find(row => row.type === 'group' && String(row.id) === id)?.item;
                        if (item) cacheGroup(item);
                        await openGroupById(id);
                    } else {
                        await selectCharacterByAvatar(id);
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
                tagAction: tagUi.activate, moreTags: tagUi.more, removeFolder: tagUi.removeFolder, saved: savedViews().ports,
            },
            old: {
                page: goToPage,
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
        drawer,
        label,
        groups,
        /** the controls and rows the page drew, null until then */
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
        /** a character it may show was saved: its row now, then its page again, which the edit may change */
        saved(id) {
            updateRow(id);
            refreshSaved();
        },
        fetchMark: () => listRequest,
        /** @param {number} mark from `fetchMark` */
        fetchedSince: mark => listRequest !== mark,
        /** its tag bar's state the view settings don't keep: whether it lists more than the first used tags */
        tagBar: { expanded: false },
        tagBarShown: () => view.get('tag_bar_shown', false) === true,
        /** @param {boolean} shown */
        setTagBarShown(shown) { view.set('tag_bar_shown', shown); },
        /** what the tags' folder navigation asks of it */
        folders: {
            /** @param {string} folderCase */
            show: folderCase => setView({ folderCase }),
            read: () => getView().folderCase,
            /** which closed folders there are, or how they are named or ordered, may have changed */
            listChanged: () => {
                printDebounced();
                void leaveMissingFolderCase();
            },
            /** @param {string} tagId whether it draws the tag as a folder entry or shows its folder case */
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
         * Takes up what the view settings keep before the list is first drawn: its search, filters, selection and
         * saved view.
         */
        restore() {
            restoreView();
            savedViews().apply();
        },
        /** The app is ready: prints no longer resume the place it kept; the saved view is read from the server. */
        async ready() {
            resumingListPlace = false;
            showSearchForm(view.get('search_form_visible', false) === true);
            void leaveMissingFolderCase();
            await savedViews().restore();
        },
        /**
         * Draws it into `given`, for a list another surface makes (a page tab, the group editor): its controls and
         * rows, in its session.
         * @param {CharacterListHosts} given
         * @param {{ region?: HTMLElement }} [where] the element holding the whole list, which its bulk commands act in;
         *   its rows' parent when absent
         */
        mount(given, { region } = {}) {
            if (drawer) throw new Error('The drawer\'s character list is drawn by the page\'s start');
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
         * Reads its view settings and draws its first page, for a list another surface made and mounted. The old
         * page's settings are read with the page and again as its chat changes: a list in its session reads none.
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

/** The drawer's character list, as the old page's session resolves its view. */
const drawer = createCharacterList({
    view: viewHandle('character_list'),
    drawer: true,
    showing: isCharacterListShowing,
    showFavs: favs => showHotswapFavs(favs),
    showGrid: grid => document.body.classList.toggle('charGalleryGrid', grid),
});

/** @returns {CharacterList} the drawer's character list */
export function drawerCharacterList() {
    return drawer;
}

/** The drawer list's filter, which older code and extensions read and set. */
export const entitiesFilter = drawer.filter;

/**
 * Prints every list again soon: the page each shows, at its place. It shares each list's own debounce, so that a list
 * asked by both prints once.
 */
export function printCharactersDebounced() {
    for (const list of characterLists()) list.printDebounced();
}

/** @param {boolean} [fullRefresh] each list's first page, at its top */
export async function printCharacters(fullRefresh = false) {
    await Promise.all(characterLists().map(list => list.print(fullRefresh)));
}

/**
 * The drawer list's sort as kept, apart from relevance while searching: `order` 'random' for a random order.
 * @returns {{ field: string, order: string, rule: string | null }}
 */
export function getCharacterListSort() {
    const rule = drawer.view.get('sort_rule', null);
    return { field: String(drawer.view.get('sort_field', 'name')), order: String(drawer.view.get('sort_order', 'asc')), rule: typeof rule === 'string' ? rule : null };
}

/** Draws the drawer's gallery rows as a grid or a list, as its view says. */
export function showCharacterGalleryGrid() {
    drawer.showGrid();
}

export function toggleCharacterGalleryGrid() {
    drawer.toggleGrid();
}

export function resetCharacterListPositionOnNextPrint() {
    drawer.resetPositionOnNextPrint();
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

/** @param {string} value */
export function setCharacterSort(value) {
    drawer.setSort(value);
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
 * @returns {Map<string, string[]>} the tags of each row the lists drew from a server answer, not from the held stores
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

/** @param {string} id a deleted character's */
export function removeCharacterListRow(id) {
    let removed = false;
    for (const list of characterLists()) removed = list.removeRow(id) || removed;
    return removed;
}

export function refreshCharacterListCurrentPage() {
    return drawer.refreshCurrentPage();
}

/**
 * @returns {number} a mark of the drawer list's page fetches so far, for `characterListFetchedSince`
 */
export function characterListFetchMark() {
    return drawer.fetchMark();
}

/**
 * @param {number} mark from `characterListFetchMark`
 * @returns {boolean} whether the drawer list has started a page fetch since the mark
 */
export function characterListFetchedSince(mark) {
    return drawer.fetchedSince(mark);
}

export function isCharacterListShowing() {
    const panel = document.getElementById('right-nav-panel');
    return Boolean(panel?.classList.contains('openDrawer')) && getComputedStyle(panel).visibility !== 'hidden';
}

export function hasActiveCharacterSearch() {
    return drawer.hasActiveSearch();
}

export function onCharacterListVisible() {
    drawer.onVisible();
}

/**
 * @returns {CharacterListPageContext}
 */
export function getCharacterListPageContext() {
    return drawer.pageContext();
}

/** @param {number} page */
export function goToCharacterListPage(page) {
    return drawer.goToPage(page);
}

/**
 * @param {(entity: Entity) => boolean} isEntity
 * @param {number} pageSize
 * @returns {Promise<number>}
 */
export function findCharacterListPage(isEntity, pageSize) {
    return drawer.findPage(isEntity, pageSize);
}

/**
 * @returns {import('./character-view.js').CharacterView}
 */
export function getCharacterView() {
    return drawer.getView();
}

/**
 * @param {Partial<import('./character-view.js').CharacterView>} view
 * @param {object} [options]
 * @param {boolean} [options.fromSearchBox]
 */
export function setCharacterView(view, options) {
    drawer.setView(view, options);
}

/**
 * Draws the drawer's list: replaces the markup's sort select, search box and tag bar with the hosts the page draws
 * them into, and answers them with the ports they act through.
 */
export function characterBrowserUi() {
    const nativeSort = /** @type {HTMLSelectElement} */ (document.getElementById('character_sort_order'));
    characterSorts.splice(0, characterSorts.length, ...[...nativeSort.options].map(option => ({ value: `${option.dataset.field}:${option.dataset.order}`, field: option.dataset.field, order: option.dataset.order,
        rule: option.dataset.rule, label: option.textContent, search: option.dataset.field === 'search' })));
    const sort = document.createElement('span'); sort.className = 'st-character-sort'; nativeSort.replaceWith(sort);
    document.getElementById('charListRandomReroll')?.remove();
    const search = document.getElementById('character_search_bar_wrapper');
    search.replaceChildren();
    const saved = document.createElement('div'); search.before(saved);
    const tagFilters = /** @type {HTMLElement} */ (document.querySelector('#rm_characters_block .rm_tag_filter'));
    tagFilters.replaceChildren();
    const folderBreadcrumbs = /** @type {HTMLElement} */ (document.querySelector('#rm_characters_block .st-folder-breadcrumbs'));
    const pagination = document.createElement('div');
    document.getElementById('rm_print_characters_pagination').append(pagination);
    /** @type {CharacterListHosts} */
    const hosts = {
        rows: /** @type {HTMLElement} */ (document.getElementById('rm_print_characters_block')), pagination, search, sort, saved, tagFilters, folderBreadcrumbs,
        bulk: /** @type {HTMLElement} */ (document.getElementById('character-bulk-controls')),
        searchForm: /** @type {HTMLElement} */ (document.getElementById('form_character_search_form')),
        searchButton: /** @type {HTMLElement} */ (document.getElementById('rm_button_search')),
    };
    onceStarted(() => { drawer.refreshSearchControls(); drawer.savedViews().refresh(); printListTagFilters(drawer); return () => {}; });
    return { ...hosts, ...drawer.ports(hosts) };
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
 * The drawer list's page, filtered and sorted in the browser as the list's view says.
 * @param {object} param0
 * @param {boolean} [param0.doFilter]
 * @param {boolean} [param0.doSort]
 * @returns {Entity[]}
 */
export function getEntitiesList({ doFilter = false, doSort = true } = {}) {
    let entities = drawer.rows().slice();
    if (doFilter) {
        entities = entitiesFilter.applyFilters(filterByTagState(filterByTagState(entities), { globalDisplayFilters: true }), { clearFuzzySearchCaches: false });
        entitiesFilter.clearFuzzySearchCaches();
    }
    if (doSort) {
        sortEntitiesList(entities, false);
    }
    return entities;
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
 * @param {'OPEN'|'CLOSED'} folderType
 * @returns {Promise<{ id: string, name: string, thing?: string } | null | undefined>}
 */
async function readFolder(id, folderType) {
    const tagLookup = await readTagsForIds([id]);
    if (!tagLookup) return undefined;
    const tag = tagLookup.tags.get(id);
    if (!tag || tag.folder_type !== folderType) return null;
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
        throw new Error(`Failed to fetch character changes: ${changesResponse.statusText}`);
    }
    return changesResponse.json();
}

/**
 * @returns {Promise<boolean>} Whether a held character changed.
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
            else if (charactersStore.has(avatar)) charactersStore.update(avatar, character);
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
 * @param {boolean} [options.skipPrint=false]
 * @param {boolean} [options.keepListPosition=false]
 */
export async function getCharacters(options = {}) {
    try {
        return await syncCharacters(options);
    } catch (error) {
        console.error('Character sync failed:', error);
        showCharacterSyncFailedToast();
    }
}

async function syncCharacters({ silent = false, skipPrint = false, keepListPosition = false } = {}) {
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

    // `skipPrint` is about the drawer's list; another list is printed while it is shown.
    await Promise.all(characterLists().filter(list => (list.drawer ? !skipPrint : list.showing())).map(list => list.print(!keepListPosition)));
}

/** The drawer's list takes up its view once the settings are read, and the saved view in use once the app is ready. */
export function initCharacterSearch() {
    eventSource.on(event_types.SETTINGS_LOADED, () => drawer.restore());
    eventSource.on(event_types.APP_READY, () => void drawer.ready());
}
