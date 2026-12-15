import { openGroupById } from './group-chats.js';
import { showHotswapFavs } from './RossAscends-mods.js';
import { characters, charactersStore, this_avatar } from './character-store.js';
import { getGroupAvatarView, applyCachedGroupChanges } from './group-chats.js';
import { groupsStore, cacheGroup } from './group-store.js';
import { auxiliaryField, sortEntitiesList } from './power-user.js';
import { normalizeFav } from './hash-utils.js';
import { debounce, delay } from './utils.js';
import { debounce_timeout } from './constants.js';
import { filterByTagState, printTagFilters, inlineTagView, tag_filter_type, applyTagsOnCharacterSelect, applyTagsOnGroupSelect, searchTagsByName, readTagsForIds, registerFolderCaseHandlers, tagQuerySortField, characterTagFilterUi } from './tags.js';
import { tagFetchStamp, isFetchedTagIdsCurrent, heldTagIdsRead } from './tag-fetch-stamps.js';
import { FILTER_STATES, FILTER_TYPES, FilterHelper, isFilterState } from './filters.js';
import { characterRepository, buildCharacterQuery, isInvalidSortFieldError, normalizeQueryRow } from './character-repository.js';
import { cleanRanges, parseSearchText, sameView, serializeSearchText, viewToQueryState, canonicalSearchField, SEARCH_FIELDS, RANGE_FIELDS } from './character-view.js';
import { applySavedView, initSavedViews, refreshSavedViewState, restoreCurrentView, savedViewsUi } from './saved-views.js';
import { searchReadDivider } from './search-read-progress.js';
import { getRandomSortSeed, rerollRandomSortSeed } from './random-sort.js';
import { t } from './i18n.js';
import { takePersonaChanges } from './personas.js';
import { Popup } from './popup.js';
import { setViewState, viewHandle, viewState, viewStore } from './view-state.js';
import { listPlaceOf, placeInView, placeRow, placeScrollTop } from './list-place.js';
import { event_types, eventSource } from './events.js';
import { getRequestHeaders } from './request-headers.js';
import { characterThumbnail, per_page_default, selectCharacterByAvatar, characterGroupOverlay } from '../script.js';
import { setNameStyles } from './names.js';
import { LIST_NAME_STYLES } from './name-scopes.js';
import { newUi, newUiStarted, onceStarted } from './new-ui-page.js';

/** The character list's view settings, as the old page's session resolves them. */
const listView = viewHandle('character_list');

/**
 * The list's sort as kept, apart from relevance while searching: `order` 'random' for a random order.
 * @returns {{ field: string, order: string, rule: string | null }}
 */
export function getCharacterListSort() {
    const rule = listView.get('sort_rule', null);
    return { field: String(listView.get('sort_field', 'name')), order: String(listView.get('sort_order', 'asc')), rule: typeof rule === 'string' ? rule : null };
}

/**
 * @param {string} field
 * @param {string} order 'random' for a random order
 * @param {string | null | undefined} rule
 */
function keepCharacterListSort(field, order, rule) {
    listView.set('sort_field', field);
    listView.set('sort_order', order);
    listView.set('sort_rule', rule ?? undefined);
}

/** Draws the gallery's rows as a grid or a list, as the list's view says. */
export function showCharacterGalleryGrid() {
    document.body.classList.toggle('charGalleryGrid', listView.get('grid', true) !== false);
}

export function toggleCharacterGalleryGrid() {
    listView.set('grid', listView.get('grid', true) === false);
    showCharacterGalleryGrid();
}

let saveCharactersPage = 0;

let saveCharactersTotal = 0;

let resetListPositionOnNextPrint = false;

const LIST_PLACE = 'character_list/place';
/** @type {import('./list-place.js').ListPlace | null} what the list shows at its top, as the person left it */
let listPlace = null;
let listPlaceRead = false;
/** Until the app is ready, the list's prints are its first and resume the place the tab kept. */
let resumingListPlace = true;
const storeListPlace = debounce(() => setViewState(LIST_PLACE, listPlace ?? undefined), debounce_timeout.quick);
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
    return list.clientHeight > 0 && isCharacterListShowing();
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
 * @param {HTMLElement} list
 */
function onListScroll(list) {
    if (!listShowsRows(list)) return;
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

/** @param {Entity} entity */
function rowKey(entity) {
    return `${entity.type}:${entity.id}`;
}

export function resetCharacterListPositionOnNextPrint() {
    resetListPositionOnNextPrint = true;
}

/**
 * @param {FilterHelper} filterHelper
 * @param {string} filterType
 * @param {any} data
 */
export function setFilterDataFromUser(filterHelper, filterType, data) {
    if (filterHelper === entitiesFilter && pendingSearchView !== null) {
        const pending = pendingSearchView;
        pendingSearchView = null;
        setCharacterView(pending, { fromSearchBox: true });
    }
    if (filterHelper === entitiesFilter && JSON.stringify(filterHelper.getFilterData(filterType)) !== JSON.stringify(data)) {
        resetListPositionOnNextPrint = true;
    }
    filterHelper.setFilterData(filterType, data);
}

/** @type {debounce_timeout} */
export const DEFAULT_PRINT_TIMEOUT = debounce_timeout.quick;

export const printCharactersDebounced = debounce(() => { printCharacters(false); }, DEFAULT_PRINT_TIMEOUT);

let pendingSearchView = null;
let changeSearchView = (view, typing) => setCharacterView(view, { fromSearchBox: typing });
let characterSorts = [];
let searchSortAvailable = false;
let searchSortSelected = false;
const fieldLabels = { name: 'Name', tag: 'Tag name', creator: 'Creator', description: 'Description', personality: 'Personality', scenario: 'Scenario', greeting: 'Greeting', alternate: 'Other greetings', example: 'Example messages', notes: 'Creator\'s notes', member: 'Group member', id: 'Group id' };
const rangeLabels = { create_date: 'Created', date_last_chat: 'Last chat', chat_size: 'Chat history size', data_size: 'Card length' };
function showViewInSearchBox() {
    if (!newUiStarted()) return;
    const view = pendingSearchView ?? getCharacterView();
    const kept = getCharacterListSort();
    newUi().characterBrowser.controls.showSearch({ view, sort: view.sort.field === 'search' ? 'search:desc' : kept.order === 'random' ? 'name:random' : `${kept.field}:${kept.order}`,
        searchSort: searchSortAvailable, random: kept.order === 'random' });
}
export function refreshCharacterSearchControls() { showViewInSearchBox(); }
export function setCharacterSort(value) {
    const sort = characterSorts.find(sort => sort.value === value);
    if (!sort) return;
    searchSortSelected = sort.search;
    if (!sort.search) keepCharacterListSort(sort.field, sort.order, sort.rule);
    resetListPositionOnNextPrint = true;
    showViewInSearchBox();
    refreshSavedViewState();
    printCharactersDebounced();
}
let drawSearchReadDivider = null;

export const entitiesFilter = new FilterHelper(printCharactersDebounced);

// View settings: the list's page size, its tags' mode ('and', 'or'), its ranges and its folder case (a tag's id).
const PAGE_SIZE = 'character_list/page_size';
const TAG_MODE_STORAGE_KEY = 'character_list/tag_mode';
const RANGES_STORAGE_KEY = 'character_list/ranges';
const FOLDER_CASE_STORAGE_KEY = 'character_list/folder_case';
const SEARCH_FORM_VISIBLE = 'character_list/search_form_visible';

function arraysHaveSameMembers(a, b) {
    const setA = new Set(Array.isArray(a) ? a : []);
    const setB = new Set(Array.isArray(b) ? b : []);
    if (setA.size !== setB.size) return false;
    for (const x of setA) {
        if (!setB.has(x)) return false;
    }
    return true;
}

export function updateCharacterListRow(id) {
    const character = charactersStore.get(id);
    if (!character || !renderedPageEntities.some(entity => entity.type === 'character' && entity.id === id)) return false;
    replaceRenderedCharacterEntity(id, character);
    void drawCharacterRows();
    return true;
}

const refreshSavedCharacterList = debounce(() => onCharacterListVisible(), 100);

/**
 * Finish a successful character write. Re-query because an edit can change search
 * membership, ordering, counts and favorites, even when its row isn't on this page.
 * Hidden lists are refreshed by onCharacterListVisible when opened.
 * @param {Character} character
 * @returns {Promise<void>}
 */
export function characterSaved(character) {
    updateCharacterListRow(character.avatar);
    refreshSavedCharacterList();
    return eventSource.emit(event_types.CHARACTER_EDITED, { detail: { character } });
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
 * @returns {Map<string, string[]>}
 */
export function getUncachedRowTagIds() {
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
export function setUncachedRowTagIds(key, tagIds, fetchStamp) {
    let changed = false;
    renderedPageEntities = renderedPageEntities.map((entity) => {
        if ((entity.type !== 'character' && entity.type !== 'group') || String(entity.id) !== key) return entity;
        const item = { ...entity.item, tag_ids: [...tagIds], tagFetchStamp: fetchStamp };
        changed = true;
        return entity.type === 'group' ? groupToEntity(item) : characterToEntity(item);
    });
    if (changed) void drawCharacterRows();
}

export function redrawUncachedRows() {
    void drawCharacterRows();
}

export function removeCharacterListRow(id) {
    if (!renderedPageEntities.some(entity => entity.type === 'character' && entity.id === id)) return false;
    renderedPageEntities = renderedPageEntities.filter(entity => !(entity.type === 'character' && entity.id === id));
    void drawCharacterRows();
    return true;
}

export function refreshCharacterListCurrentPage() {
    if (!serverPagedList || !newUiStarted()) return false;
    void loadCharacterPage(saveCharactersPage || 1, listPageSize, { keepScroll: true });
    return true;
}

let listPageSize = 25;
let activeListQuery = null;
let listRequest = 0;
let pageFetchesInFlight = 0;
let visibleRefreshPending = false;
let serverPagedList = false;

/**
 * @returns {number} a mark of the list's page fetches so far, for `characterListFetchedSince`
 */
export function characterListFetchMark() {
    return listRequest;
}

/**
 * @param {number} mark from `characterListFetchMark`
 * @returns {boolean} whether the list has started a page fetch since the mark
 */
export function characterListFetchedSince(mark) {
    return listRequest !== mark;
}

export function isCharacterListShowing() {
    const panel = document.getElementById('right-nav-panel');
    return Boolean(panel?.classList.contains('openDrawer')) && getComputedStyle(panel).visibility !== 'hidden';
}

export function hasActiveCharacterSearch() {
    return String(entitiesFilter.getFilterData(FILTER_TYPES.SEARCH) ?? '').trim().length > 0;
}

export function onCharacterListVisible() {
    if (!isCharacterListShowing()) return;
    if (pageFetchesInFlight > 0) {
        visibleRefreshPending = true;
        return;
    }
    if (!serverPagedList) return;
    refreshCharacterListCurrentPage();
}

/** @type {('rows'|'total')[]} */
const PAGE_WANT = ['rows', 'total'];

/** @type {Entity[]} */
let renderedPageEntities = [];

/**
 * @typedef {object} CharacterListPageContext
 * @property {{ filter: object, sort: object|undefined } | null} query
 * @property {string} queryKey
 * @property {number} pageOffset
 * @property {number} total
 * @property {boolean} totalApprox
 */

/** @type {CharacterListPageContext} */
let listPageContext = { query: null, queryKey: '', pageOffset: 0, total: 0, totalApprox: false };

/**
 * @returns {CharacterListPageContext}
 */
export function getCharacterListPageContext() {
    return listPageContext;
}

function replaceRenderedCharacterEntity(id, character) {
    renderedPageEntities = renderedPageEntities.map(entity =>
        entity.type === 'character' && entity.id === id ? characterToEntity(character) : entity);
}

export async function printCharacters(fullRefresh = false) {
    if (!newUiStarted()) return;
    if (!listPlaceRead) {
        listPlaceRead = true;
        listPlace = listPlaceOf(viewState(LIST_PLACE, null));
    }
    const resumed = resumingListPlace ? listPlace : null;
    const reset = !resumed && (fullRefresh || resetListPositionOnNextPrint);
    resetListPositionOnNextPrint = false;
    if (reset) saveCharactersPage = 1;
    verifyCharactersSearchSortRule();
    showViewInSearchBox();
    refreshSavedViewState();
    printTagFilters(tag_filter_type.character);
    printTagFilters(tag_filter_type.group_members_list);
    printTagFilters(tag_filter_type.group_candidates_list);
    applyTagsOnCharacterSelect();
    applyTagsOnGroupSelect();
    listPageSize = Number(viewState(PAGE_SIZE, 0)) || per_page_default;
    activeListQuery = buildCharacterQueryFromCurrentFilterState();
    serverPagedList = true;
    const page = resumed ? Math.floor(resumed.position / listPageSize) + 1 : saveCharactersPage || 1;
    await loadCharacterPage(page, listPageSize, { reset, keepScroll: resumed !== null });
}

/**
 * The repository retains its cache, query pins and fresh-answer callbacks. Solid owns the DOM.
 * `keepScroll`, or a reload of the same page, keeps the list's place: when its row has moved to another page of the
 * same query (and `follow`), that page is loaded instead.
 */
async function loadCharacterPage(page, size, { reset = false, keepScroll = false, follow = true } = {}) {
    if (!activeListQuery || !newUiStarted()) return;
    const request = ++listRequest;
    const query = activeListQuery;
    const list = /** @type {HTMLElement} */ (document.getElementById('rm_print_characters_block'));
    const oldPage = saveCharactersPage || 1;
    const top = list.scrollTop;
    const bottom = top + list.clientHeight >= list.scrollHeight - 1;
    const scrollTo = reset ? 'top' : keepScroll || page === oldPage ? 'place' : page > oldPage && bottom ? 'top' : page < oldPage && top <= 1 ? 'bottom' : top;
    let fresh = null;
    let committed = false;
    let resolvedSort = query.sort;
    const commit = async (result, preserveScroll = false) => {
        if (request !== listRequest || query !== activeListQuery) return;
        const scroll = preserveScroll ? 'place' : scrollTo;
        const keptTop = preserveScroll ? list.scrollTop : top;
        const rows = Array.isArray(result.rows) ? result.rows : [];
        const total = Number(String(result.total ?? 0).replace(/^~/, ''));
        saveCharactersTotal = Number.isFinite(total) ? total : 0;
        const last = Math.max(1, Math.ceil(saveCharactersTotal / size));
        if (page > last && rows.length === 0) {
            await loadCharacterPage(last, size, { keepScroll: true });
            return;
        }
        saveCharactersPage = page;
        listPageSize = size;
        renderedPageEntities = rows.map(queryRowToEntity);
        listPageContext = {
            query: { filter: query.filter, sort: resolvedSort },
            queryKey: JSON.stringify({ filter: query.filter, sort: resolvedSort }),
            pageOffset: (page - 1) * size,
            total: saveCharactersTotal,
            totalApprox: isApproxTotal(result.total),
        };
        if (result.favs) showHotswapFavs(result.favs);
        if (result.nameStyles) setNameStyles(LIST_NAME_STYLES, result.nameStyles);
        await drawCharacterRows();
        if (request !== listRequest) return;
        drawSearchReadDivider?.(list, listPageContext.queryKey, listPageContext.pageOffset);
        if (scroll === 'place' && listPlace) {
            const { row } = listPlace;
            if (follow && !renderedPageEntities.some(entity => rowKey(entity) === row)) {
                const found = await findCharacterListPage(entity => rowKey(entity) === row, size);
                if (request !== listRequest) return;
                if (found > 0 && found !== page) {
                    await loadCharacterPage(found, size, { keepScroll: true, follow: false });
                    return;
                }
            }
            if (!showListPlace(list) && listShowsRows(list)) {
                list.scrollTop = keptTop;
                setListPlace(placeInView(list) ?? listPlace);
            }
        } else {
            list.scrollTop = scroll === 'bottom' ? list.scrollHeight : scroll === 'top' ? 0 : scroll === 'place' ? keptTop : scroll;
            setListPlace(null);
            settleListLayout(list);
        }
        await eventSource.emit(event_types.CHARACTER_PAGE_LOADED);
    };
    pageFetchesInFlight++;
    newUi().characterBrowser.loading(true);
    try {
        const sortedPage = await queryWithSortFallback(query.filter, query.sort, trySort => characterRepository.query(query.filter, trySort, page, size, PAGE_WANT, {
            favs: hotswapQuery(trySort !== query.sort), draws: LIST_NAME_STYLES,
            onFresh: result => {
                if (request !== listRequest || query !== activeListQuery) return;
                fresh = result;
                if (committed) void commit(result, true).catch(error => console.error('[characters] fresh page:', error));
            },
        }));
        resolvedSort = sortedPage.sort;
        await commit(fresh ?? sortedPage.result);
        committed = true;
    } catch (error) {
        if (request === listRequest) newUi().characterBrowser.loading(false, error.message ?? String(error));
        console.error('[characters] page query:', error);
    } finally {
        pageFetchesInFlight--;
        if (pageFetchesInFlight === 0 && visibleRefreshPending) {
            visibleRefreshPending = false;
            onCharacterListVisible();
        }
    }
}

export function goToCharacterListPage(page) {
    return loadCharacterPage(page, listPageSize);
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
        tags: folder ? [] : inlineTagView(ids), groupAvatar: group ? getGroupAvatarView(item) : undefined,
        members: members.map(member => ({ thing: String(member.thing ?? ''), text: member.name, labelKind: 'name' })),
    };
}

async function drawCharacterRows() {
    if (!newUiStarted()) return;
    await newUi().characterBrowser.show({ rows: renderedPageEntities.map(browserRow), page: saveCharactersPage || 1,
        size: listPageSize, total: saveCharactersTotal, approximate: listPageContext.totalApprox });
    const list = document.getElementById('rm_print_characters_block');
    if (!listResize || !list) return;
    listResize.disconnect();
    listResize.observe(list);
    for (const row of list.querySelectorAll('[data-search-result-id]')) listResize.observe(row);
}

export function characterBrowserUi() {
    const nativeSort = document.getElementById('character_sort_order');
    characterSorts = [...nativeSort.options].map(option => ({ value: `${option.dataset.field}:${option.dataset.order}`, field: option.dataset.field, order: option.dataset.order,
        rule: option.dataset.rule, label: option.textContent, search: option.dataset.field === 'search' }));
    const sort = document.createElement('span'); sort.className = 'st-character-sort'; nativeSort.replaceWith(sort);
    document.getElementById('charListRandomReroll')?.remove();
    const search = document.getElementById('character_search_bar_wrapper');
    search.replaceChildren();
    const saved = document.createElement('div'); search.before(saved);
    const tagFilters = document.querySelector('#rm_characters_block .rm_tag_filter');
    tagFilters.replaceChildren();
    const folderBreadcrumbs = document.querySelector('#rm_characters_block .st-folder-breadcrumbs');
    const tagUi = characterTagFilterUi();
    onceStarted(() => { showViewInSearchBox(); refreshSavedViewState(); printTagFilters(tag_filter_type.character); return () => {}; });
    const pagination = document.createElement('div');
    document.getElementById('rm_print_characters_pagination').append(pagination);
    const list = /** @type {HTMLElement} */ (document.getElementById('rm_print_characters_block'));
    // The list keeps its place by the row at its top; the browser's own anchoring would move it by another node.
    list.style.overflowAnchor = 'none';
    list.addEventListener('scroll', () => onListScroll(list), { passive: true });
    listResize = new ResizeObserver(() => onListResize(list));
    listResize.observe(list);
    return {
        rows: document.getElementById('rm_print_characters_block'), pagination, search, sort, saved, tagFilters, folderBreadcrumbs,
        bulk: document.getElementById('character-bulk-controls'),
        actions: {
            mode(selecting) { selecting ? characterGroupOverlay.selectState() : characterGroupOverlay.browseState(); },
            all: () => characterGroupOverlay.toggleSelectAll(),
            toggle: (id, position, shift) => characterGroupOverlay.toggleCharacter(id, position, shift),
            async activate(type, id) {
                if (type === 'folder') { setCharacterView({ folderCase: id }); return; }
                if (type === 'group') {
                    const item = renderedPageEntities.find(row => row.type === 'group' && String(row.id) === id)?.item;
                    if (item) cacheGroup(item);
                    await openGroupById(id);
                } else {
                    await selectCharacterByAvatar(id);
                }
            },
            async bulk(action) {
                await characterGroupOverlay[{ favorite: 'handleContextMenuFavorite', tag: 'handleContextMenuTag', duplicate: 'handleContextMenuDuplicate', persona: 'handleContextMenuPersona', delete: 'handleContextMenuDelete' }[action]]();
            },
        },
        controls: {
            change: (view, typing) => changeSearchView(view, typing),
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
            sort: setCharacterSort,
            reroll() { rerollRandomSortSeed(viewStore); void printCharacters(true); },
            sorts: characterSorts,
            fields: Object.entries(SEARCH_FIELDS).map(([value, aliases]) => ({ value, aliases: [...aliases], label: fieldLabels[value] ?? value })),
            ranges: Object.entries(RANGE_FIELDS).map(([field, { unit }]) => ({ field, unit, label: rangeLabels[field] ?? field })),
            tagAction: tagUi.activate, moreTags: tagUi.more, removeFolder: tagUi.removeFolder, saved: savedViewsUi(),
        },
        old: {
            page: goToCharacterListPage,
            async size(size) {
                setViewState(PAGE_SIZE, Number(size));
                await loadCharacterPage(1, size, { reset: true });
            },
        },
    };
}

function verifyCharactersSearchSortRule() {
    const searching = hasActiveCharacterSearch();
    if (searching && !searchSortAvailable) searchSortSelected = true;
    if (!searching) searchSortSelected = false;
    searchSortAvailable = searching;
}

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

function isSearchSortSelected() { return searchSortSelected; }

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
 * @returns {'and'|'or'}
 */
function readTagMode() {
    return viewState(TAG_MODE_STORAGE_KEY, 'and') === 'or' ? 'or' : 'and';
}

/**
 * @returns {import('./character-view.js').CharacterView['ranges']}
 */
function readRanges() {
    return cleanRanges(/** @type {any} */ (viewState(RANGES_STORAGE_KEY, undefined)) ?? undefined);
}

/**
 * @returns {string}
 */
function readFolderCase() {
    const folderCase = viewState(FOLDER_CASE_STORAGE_KEY, null);
    return typeof folderCase === 'string' && folderCase ? folderCase : 'none';
}

/** @param {string|null|undefined} folderCase */
function writeFolderCase(folderCase) {
    const value = folderCase || 'none';
    if (readFolderCase() === value) return;
    setViewState(FOLDER_CASE_STORAGE_KEY, value === 'none' ? undefined : value);
}

/** @param {import('./character-view.js').CharacterView['ranges']} ranges */
function writeRanges(ranges) {
    const clean = cleanRanges(ranges);
    if (JSON.stringify(readRanges() ?? null) === JSON.stringify(clean ?? null)) return;
    setViewState(RANGES_STORAGE_KEY, clean ?? undefined);
}

/** @param {'and'|'or'} mode */
function writeTagMode(mode) {
    if (readTagMode() !== mode) setViewState(TAG_MODE_STORAGE_KEY, mode);
}

/**
 * @returns {import('./character-view.js').CharacterView}
 */
export function getCharacterView() {
    const tagFilterData = entitiesFilter.getFilterData(FILTER_TYPES.TAG) ?? { selected: [], excluded: [] };
    const { text, conditions } = parseSearchText(entitiesFilter.getFilterData(FILTER_TYPES.SEARCH) ?? '');
    const isSearchSort = hasActiveCharacterSearch() && isSearchSortSelected();
    /** @type {{ field: string, order: 'asc'|'desc', seed?: number }} */
    const kept = getCharacterListSort();
    const listSort = kept.order === 'random'
        ? { field: 'random', order: 'asc', seed: getRandomSortSeed(viewStore) }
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
        fav: triStateToBoolean(entitiesFilter.getFilterData(FILTER_TYPES.FAV)),
        group: triStateToBoolean(entitiesFilter.getFilterData(FILTER_TYPES.GROUP)),
        sort,
        folderCase: readFolderCase(),
    };
}

/**
 * @param {Partial<import('./character-view.js').CharacterView>} view
 * @param {object} [options]
 * @param {boolean} [options.fromSearchBox]
 */
export function setCharacterView(view, { fromSearchBox = false } = {}) {
    const current = getCharacterView();
    const pending = fromSearchBox ? null : pendingSearchView;
    if (!fromSearchBox) pendingSearchView = null;
    const next = { ...current, ...pending, ...view };
    if (sameView(current, next)) return;

    entitiesFilter.setFilterData(FILTER_TYPES.SEARCH, serializeSearchText(next), true);
    entitiesFilter.setFilterData(FILTER_TYPES.TAG, { selected: [...next.tags.include], excluded: [...next.tags.exclude] }, true);
    writeTagMode(next.tags.mode === 'or' ? 'or' : 'and');
    writeRanges(next.ranges);
    writeFolderCase(next.folderCase);
    entitiesFilter.setFilterData(FILTER_TYPES.FAV, booleanToTriState(next.fav), true);
    entitiesFilter.setFilterData(FILTER_TYPES.GROUP, booleanToTriState(next.group), true);
    if (JSON.stringify(current.sort) !== JSON.stringify(next.sort)) {
        searchSortSelected = next.sort.field === 'search';
        if (!searchSortSelected) {
            const random = next.sort.field === 'random';
            keepCharacterListSort(random ? 'name' : next.sort.field, random ? 'random' : next.sort.order, next.sort.field === 'fav' ? 'boolean' : undefined);
        }
    }
    resetListPositionOnNextPrint = true;
    if (!fromSearchBox) showViewInSearchBox();
    refreshSavedViewState();
    printCharactersDebounced();
}


function buildCharacterQueryFromCurrentFilterState() {
    return listQuery(getCharacterView());
}

/**
 * @param {import('./character-view.js').CharacterView} view
 */
function listQuery(view) {
    return buildCharacterQuery({ ...viewToQueryState(view, { includeGroups: true }), folderOrder: tagQuerySortField() });
}

const HOTSWAP_FAVS_LIMIT = 25;

/**
 * @param {boolean} fallback
 * @returns {import('./character-repository.js').FavsQuery}
 */
function hotswapQuery(fallback) {
    const kept = getCharacterListSort();
    const isRandom = kept.order === 'random';
    const { filter, sort } = buildCharacterQuery({
        fav: true,
        includeGroups: true,
        searchTerm: entitiesFilter.getFilterData(FILTER_TYPES.SEARCH) || '',
        sortField: isRandom ? 'random' : kept.field,
        sortOrder: kept.order === 'desc' ? 'desc' : 'asc',
        randomSeed: isRandom ? getRandomSortSeed(viewStore) : undefined,
    });
    return { filter, sort: fallback ? fallbackSort(filter) : sort, pageSize: HOTSWAP_FAVS_LIMIT };
}

/** @returns {Entity} */
function queryRowToEntity(row) {
    const { type, item } = normalizeQueryRow(row);
    if (type === 'folder') return { item, id: /** @type {any} */ (item).id, type: 'folder' };
    return type === 'group' ? groupToEntity(item) : characterToEntity(item);
}

function applyFinalFilterRun(entities) {
    const beforeFinalEntities = filterByTagState(entities, { globalDisplayFilters: true });
    return entitiesFilter.applyFilters(beforeFinalEntities, { clearFuzzySearchCaches: false });
}

const FIND_PAGE_CHUNK_SIZE = 1000;

/**
 * @param {(entity: Entity) => boolean} isEntity
 * @param {number} pageSize
 * @returns {Promise<number>}
 */
export async function findCharacterListPage(isEntity, pageSize) {
    const { filter, sort: requestedSort } = buildCharacterQueryFromCurrentFilterState();
    let sort = requestedSort;
    for (let chunk = 1; ; chunk++) {
        const sortedPage = await queryWithSortFallback(filter, sort,
            trySort => characterRepository.query(filter, trySort, chunk, FIND_PAGE_CHUNK_SIZE, ['rows']));
        sort = sortedPage.sort;
        const rows = sortedPage.result.rows ?? [];
        const index = rows.findIndex(row => isEntity(queryRowToEntity(row)));
        if (index !== -1) return Math.floor(((chunk - 1) * FIND_PAGE_CHUNK_SIZE + index) / pageSize) + 1;
        if (rows.length < FIND_PAGE_CHUNK_SIZE) return -1;
    }
}

/**
 * @param {object} param0
 * @param {boolean} [param0.doFilter]
 * @param {boolean} [param0.doSort]
 * @returns {Entity[]}
 */
export function getEntitiesList({ doFilter = false, doSort = true } = {}) {
    let entities = renderedPageEntities.slice();
    if (doFilter) {
        entities = applyFinalFilterRun(filterByTagState(entities));
        entitiesFilter.clearFuzzySearchCaches();
    }
    if (doSort) {
        sortEntitiesList(entities, false);
    }
    return entities;
}

/**
 * @param {string} id
 * @param {import('./character-view.js').CharacterView | null} view
 */
async function pinSavedViewPage(id, view) {
    const owner = `view:${id}`;
    if (!view) {
        await characterRepository.unpinPages(owner);
        return;
    }
    const pageSize = Number(viewState(PAGE_SIZE, 0)) || per_page_default;
    const { filter, sort } = listQuery(view);
    await characterRepository.pinPage(owner, filter, sort, 1, pageSize, PAGE_WANT);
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
 * Shows the rest case when the folder whose case is shown is no longer a closed folder.
 */
async function leaveMissingFolderCase() {
    const folderCase = getCharacterView().folderCase;
    if (folderCase === 'none') return;
    const folder = await readFolder(folderCase, 'CLOSED');
    if (folder === null && getCharacterView().folderCase === folderCase) setCharacterView({ folderCase: 'none' });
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

    if (skipPrint) return;
    await printCharacters(!keepListPosition);
}

/**
 * @param {number|string|undefined} total
 * @returns {boolean}
 */
function isApproxTotal(total) {
    return typeof total === 'string' && total.startsWith('~');
}

export function initCharacterSearch() {
    drawSearchReadDivider = searchReadDivider(viewStore, isCharacterListShowing, () => t`↑ Unread ↑`);
    /** @type {Partial<import('./character-view.js').CharacterView> | null} */
    pendingSearchView = null;
    const debouncedCharacterSearch = debounce(() => {
        const view = pendingSearchView;
        pendingSearchView = null;
        if (view) setCharacterView(view, { fromSearchBox: true });
    });
    window.addEventListener('pagehide', () => {
        const view = pendingSearchView;
        pendingSearchView = null;
        if (view) setCharacterView(view, { fromSearchBox: true });
    });

    const searchForm = $('#form_character_search_form');
    const searchButton = $('#rm_button_search');
    changeSearchView = (view, fromSearchBox) => {
        if (fromSearchBox) { pendingSearchView = view; debouncedCharacterSearch(); } else { pendingSearchView = null; setCharacterView(view, { fromSearchBox: true }); showViewInSearchBox(); }
    };
    showViewInSearchBox();
    initSavedViews({
        getView: getCharacterView,
        setView: view => setCharacterView(view),
        sameView,
        headers: () => getRequestHeaders(),
        storage: viewStore,
        translate: t,
        folders: {
            list: readOpenFolderPage,
            get: id => readFolder(id, 'OPEN'),
        },
        pinView: (id, view) => void pinSavedViewPage(id, view),
    });
    registerFolderCaseHandlers({
        show: folderCase => setCharacterView({ folderCase }),
        read: () => getCharacterView().folderCase,
        listChanged: () => {
            printCharactersDebounced();
            void leaveMissingFolderCase();
        },
        shows: tagId => getCharacterView().folderCase === tagId || renderedPageEntities.some(entity => entity.type === 'folder' && entity.id === tagId),
    });


    searchButton.on('click', function () {
        const newVisibility = !searchForm.is(':visible');
        searchForm.toggle(newVisibility);
        searchButton.toggleClass('active', newVisibility);
        setViewState(SEARCH_FORM_VISIBLE, newVisibility);
        if (newVisibility) {
            document.getElementById('character_search_bar')?.focus();
        }
    });

    eventSource.on(event_types.SETTINGS_LOADED, () => applySavedView());
    eventSource.on(event_types.APP_READY, () => {
        resumingListPlace = false;
        void restoreCurrentView();
        void leaveMissingFolderCase();
        const isVisible = viewState(SEARCH_FORM_VISIBLE, false) === true;
        searchForm.toggle(isVisible);
        searchButton.toggleClass('active', isVisible);
    });
}
