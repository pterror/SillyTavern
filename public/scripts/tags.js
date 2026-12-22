import {
    getCurrentCharacter,
    getSelectionState,
    saveSettingsDebounced,
    menu_type,
} from '../script.js';
import {
    characterLists, characterListOf, printCharactersDebounced, getUncachedRowTagIds, setUncachedRowTagIds,
    redrawUncachedRows,
} from './character-list.js';
import { getRequestHeaders } from './request-headers.js';
import { eventSource, event_types } from './events.js';
import { characters, charactersStore } from './character-store.js';
import { FILTER_TYPES, FILTER_STATES, DEFAULT_FILTER_STATE, isFilterState, FilterHelper } from './filters.js';

import { selected_group } from './group-chats.js';
import { groupsStore } from './group-store.js';
import { download, onlyUnique, parseJsonFile, uuidv4, equalsIgnoreCaseAndAccents, includesIgnoreCaseAndAccents, removeFromArray, debounce, cancelDebounce, escapeHtml } from './utils.js';
import { power_user, invalidateCharactersFuseIndex, invalidateGroupsFuseIndex, invalidateTagsFuseIndex } from './power-user.js';
import { EntityStore, onAnyEntityStoreChange } from './entity-store.js';
import { text } from '../../packages/protocol/src/text.js';
import { debounce_timeout } from './constants.js';
import { t } from './i18n.js';
import { contentHashOf } from './hash-utils.js';
import { dropOldTagsCache } from './tags-cache.js';
import { mergedTagTarget, displayedTagIds, deletedAndMergedTags, takeInMergedTags } from './tag-merges.js';
import { beginLocalTagChange, heldTagIdsRead, isFetchedTagIdsCurrent, tagFetchStamp } from './tag-fetch-stamps.js';
import { newUi, newUiStarted } from './new-ui-page.js';
import { addNameStyles } from './names.js';
import { TAG_NAME_STYLES } from './name-scopes.js';
import { isCharacterFilename } from './character-filename.js';

export {
    loadTagsFromServer,
    reindexTagAssignments,
    printTagFilters,
    getTagsList,
    compareTagsForSort,
    tagsStore,
    isTagAssignedToKey,
    mergeServerTagDefinitions,
    rereadResidentEntityTagIds,
};

/** `SavedTagFilters` field holding each actionable filter's state. */
const ACTIONABLE_FILTER_FIELDS = Object.freeze({
    GROUP: 'groups',
    FAV: 'favorites',
});

/**
 * A list's tag filters as stored in its `tag_filters` view setting.
 * @typedef {{ selected: string[], excluded: string[], favorites?: 'SELECTED' | 'EXCLUDED', groups?: 'SELECTED' | 'EXCLUDED' }} SavedTagFilters
 */

/**
 * @typedef {{ read(): unknown, write(value: unknown): void }} TagFiltersStore
 */

/**
 * @param {FilterHelper} filterHelper
 * @returns {TagFiltersStore | null} null when `filterHelper` belongs to no character list
 */
function tagFiltersStore(filterHelper) {
    const list = characterListOf(filterHelper);
    if (!list) return null;
    return { read: () => list.view.get('tag_filters', null), write: value => list.view.set('tag_filters', value) };
}

/** @returns {FilterHelper[]} filters of every character list */
function tagFilterHelpers() {
    return characterLists().map(list => list.filter);
}

/**
 * @param {TagFiltersStore} store
 * @returns {SavedTagFilters} a sanitized copy
 */
function savedTagFilters(store) {
    const saved = /** @type {any} */ (store.read());
    /** @type {SavedTagFilters} */
    const out = {
        selected: Array.isArray(saved?.selected) ? saved.selected.filter(id => typeof id === 'string') : [],
        excluded: Array.isArray(saved?.excluded) ? saved.excluded.filter(id => typeof id === 'string') : [],
    };
    for (const field of Object.values(ACTIONABLE_FILTER_FIELDS)) if (saved?.[field] === 'SELECTED' || saved?.[field] === 'EXCLUDED') out[field] = saved[field];
    return out;
}

/**
 * Writes `filters` to `store`; writes undefined when no filter is set, clearing the setting.
 * @param {TagFiltersStore} store
 * @param {SavedTagFilters} filters
 */
function saveTagFilters(store, filters) {
    const any = filters.selected.length || filters.excluded.length || Object.values(ACTIONABLE_FILTER_FIELDS).some(field => filters[field]);
    store.write(any ? filters : undefined);
}

/**
 * Sets `tagId`'s filter state in `store`.
 * @param {TagFiltersStore} store
 * @param {string} tagId
 * @param {string} state
 */
function saveTagFilterState(store, tagId, state) {
    const filters = savedTagFilters(store);
    filters.selected = filters.selected.filter(id => id !== tagId);
    filters.excluded = filters.excluded.filter(id => id !== tagId);
    if (state === 'SELECTED') filters.selected.push(tagId);
    if (state === 'EXCLUDED') filters.excluded.push(tagId);
    saveTagFilters(store, filters);
}

/**
 * Sets an actionable filter's state (favorites, groups) in `store`.
 * @param {TagFiltersStore} store
 * @param {'favorites' | 'groups'} field
 * @param {string} state
 */
function saveActionableFilterState(store, field, state) {
    const filters = savedTagFilters(store);
    if (state === 'SELECTED' || state === 'EXCLUDED') filters[field] = state;
    else delete filters[field];
    saveTagFilters(store, filters);
}

/**
 * @param {Tag} tag
 * @returns {Tag}
 */
function tagDefinitionToStore(tag) {
    const definition = { ...tag };
    delete definition.filter_state;
    delete definition.thing;
    return definition;
}

/**
 * Adds a response's `nameStyles` to `TAG_NAME_STYLES`.
 * @param {any} withNameStyles
 */
function setTagNameStyles(withNameStyles) {
    if (withNameStyles?.nameStyles) addNameStyles(TAG_NAME_STYLES, withNameStyles.nameStyles);
}

/** @enum {number} */
export const tag_filter_type = {
    character: 0,
    /** @deprecated use `group_candidates_list` instead */
    group_member: 1,
    group_candidates_list: 1,
    group_members_list: 2,
};

/** @enum {string} */
export const tag_sort_mode = {
    MANUAL: 'manual',
    ALPHABETICAL: 'alphabetical',
    BY_ENTRIES: 'by_entries',
};

const ACTIONABLE_TAGS = {
    FAV: { id: '1', sort_order: 1, name: 'Show only favorites', icon: 'fa-solid fa-star', class: 'filterByFavorites' },
    GROUP: { id: '0', sort_order: 2, name: 'Show only groups', icon: 'fa-solid fa-users', class: 'filterByGroups' },
    VIEW: { id: '2', sort_order: 4, name: 'Manage tags', icon: 'fa-solid fa-gear', class: 'manageTags' },
    HINT: { id: '3', sort_order: 5, name: 'Show Tag List', icon: 'fa-solid fa-tags', class: 'showTagList' },
    UNFILTER: { id: '5', sort_order: 6, name: 'Clear all filters', icon: 'fa-solid fa-filter-circle-xmark', class: 'clearAllFilters' },
};

/** @type {Map<string, string>|null} */
let TAG_ID_TO_FILTER_TYPE = null;

/**
 * @returns {Map<string, string>}
 */
function getTagIdToFilterType() {
    if (TAG_ID_TO_FILTER_TYPE === null) {
        TAG_ID_TO_FILTER_TYPE = new Map([
            [ACTIONABLE_TAGS.FAV.id, FILTER_TYPES.FAV],
            [ACTIONABLE_TAGS.GROUP.id, FILTER_TYPES.GROUP],
        ]);
    }
    return TAG_ID_TO_FILTER_TYPE;
}

/** @type {{[key: string]: Tag}} */
const InListActionable = {
};

/**
 * @typedef FolderType
 * @property {string} icon
 * @property {string} class
 * @property {string} [fa_icon]
 * @property {string} [tooltip]
 * @property {string} [color]
 * @property {string} [size]
 */

/** @type {{ OPEN: FolderType, CLOSED: FolderType, NONE: FolderType, [key: string]: FolderType }} */
const TAG_FOLDER_TYPES = {
    OPEN: { icon: '✔', class: 'folder_open', fa_icon: 'fa-folder-open', tooltip: 'Open Folder (Show all characters even if not selected)', color: 'green', size: '1' },
    CLOSED: { icon: '👁', class: 'folder_closed', fa_icon: 'fa-eye-slash', tooltip: 'Closed Folder (Hide all characters unless selected)', color: 'lightgoldenrodyellow', size: '0.7' },
    NONE: { icon: '✕', class: 'no_folder', tooltip: 'No Folder', color: 'red', size: '1' },
};
const TAG_FOLDER_DEFAULT_TYPE = 'NONE';

/**
 * @typedef {object} Tag
 * @property {string} id
 * @property {string} name
 * @property {string} [folder_type]
 * @property {string} [filter_state]
 * @property {number} [sort_order]
 * @property {string} [thing] entity id used to look up its name style; set by the server, never stored
 * @property {number} [create_date]
 * @property {boolean} [is_hidden_on_character_card]
 * @property {boolean} [personal] its uses are personal unless switched on their character (absent: public)
 * @property {function} [action]
 * @property {string} [class]
 * @property {string} [icon]
 * @property {string} [title]
 */

/** @type {Tag[]} */
const tags = [];

/**
 * @extends {EntityStore<Tag>}
 */
class TagStore extends EntityStore {
    /** @param {Tag[]} array */
    constructor(array) {
        super(array, tag => tag.id);
    }

    /**
     * @param {string} id
     * @returns {Tag|undefined}
     */
    get(id) {
        const indexed = super.get(id);
        if (indexed || this.array.length === this.byId.size) return indexed;
        return this.array.find(tag => isTagObject(tag) && tag.id === id);
    }

    /**
     * @param {string} id
     * @returns {boolean}
     */
    has(id) {
        return this.get(id) !== undefined;
    }
}

/** @type {EntityStore<Tag>} */
let tagsStore = new TagStore(tags);

/**
 * @param {string} key
 * @returns {string[]|undefined}
 */
function resolveTagIdsArray(key) {
    const character = charactersStore.get(key);
    if (character) {
        if (!Array.isArray(character.tag_ids)) character.tag_ids = [];
        return character.tag_ids;
    }
    const group = groupsStore.get(key);
    if (group) {
        if (!Array.isArray(group.tag_ids)) group.tag_ids = [];
        return group.tag_ids;
    }
    return undefined;
}

function* allTagIdsEntries() {
    for (const character of charactersStore.getAll()) {
        if (!character.avatar) continue;
        if (!Array.isArray(character.tag_ids)) character.tag_ids = [];
        yield /** @type {[string, string[]]} */ ([character.avatar, character.tag_ids]);
    }
    for (const group of groupsStore.getAll()) {
        if (!group.id) continue;
        if (!Array.isArray(group.tag_ids)) group.tag_ids = [];
        yield /** @type {[string, string[]]} */ ([String(group.id), group.tag_ids]);
    }
}

/**
 * @param {Map<string, string[]>} uncachedRows
 * @returns {string[]}
 */
function onScreenEntityKeys(uncachedRows) {
    const keys = [];
    for (const [key] of allTagIdsEntries()) keys.push(key);
    for (const key of uncachedRows.keys()) keys.push(key);
    return keys;
}

/**
 * @param {string} key
 * @returns {string[]}
 */
function getTagIdsForKey(key) {
    return resolveTagIdsArray(key) ?? [];
}

/**
 * @param {string} key
 * @param {string} tagId
 * @returns {boolean}
 */
function isTagAssignedToKey(key, tagId) {
    return getTagIdsForKey(key).includes(tagId);
}

/** @type {Map<string, Promise<void>>} */
const tagSaveChains = new Map();

let tagSavesPending = 0;

/** @type {{ key: string, tagId: string, assign: boolean }[]} */
const tagSavesNotStored = [];

/**
 * @template T
 * @param {string} key
 * @param {() => Promise<T>} save
 * @returns {() => Promise<T>}
 */
function queueTagSave(key, save) {
    const saved = beginLocalTagChange(key);
    tagSavesPending++;
    const before = tagSaveChains.get(key) ?? Promise.resolve();
    /** @type {() => void} */
    let finished;
    const done = /** @type {Promise<void>} */ (new Promise(resolve => { finished = () => resolve(); }));
    tagSaveChains.set(key, done);
    return async () => {
        try {
            await before;
            return await save();
        } finally {
            saved();
            finished();
            if (tagSaveChains.get(key) === done) tagSaveChains.delete(key);
            if (--tagSavesPending === 0) {
                reportTagSavesNotStored();
                rereadEntitiesLeftWaiting();
                refreshUsedTagBars();
            }
        }
    };
}

/** @type {{ key: string, tagId: string, tagName: string, assigned: string | null }[]} */
const tagAssignsNotAsRequested = [];

/**
 * @param {string} key
 * @returns {string}
 */
function nameOfKey(key) {
    return charactersStore.get(key)?.name ?? groupsStore.get(key)?.name ?? key;
}

async function reportTagAssignsNotAsRequested() {
    const notAsRequested = tagAssignsNotAsRequested.splice(0);
    if (!notAsRequested.length) return;

    for (const { tagId, assigned } of notAsRequested) {
        if (!tagsStore.has(tagId)) continue;
        if (assigned !== null && assigned !== tagId) await dropTagLocally(tagId, { replaceWithId: assigned });
        else await resyncRejectedTag(tagId);
    }
    await rereadResidentEntityTagIds(notAsRequested.map(x => x.key).filter(onlyUnique));

    const lines = notAsRequested.map(({ key, tagId, tagName, assigned }) => {
        const tag = escapeHtml(tagName);
        const entityName = escapeHtml(String(nameOfKey(key)));
        if (assigned === null) return t`'${tag}' was not added to ${entityName}: the tag was deleted.`;
        if (assigned === tagId) return t`'${tag}' was deleted, so it does not show on ${entityName}.`;
        const target = escapeHtml(String(tagsStore.get(assigned)?.name ?? assigned));
        return t`'${tag}' was deleted and merged into '${target}', so ${entityName} got '${target}'.`;
    });
    toastr.warning(lines.join('<br />'), t`Tag was deleted`, { escapeHtml: false, timeOut: 0, extendedTimeOut: 0 });
}

function reportTagSavesNotStored() {
    reportTagAssignsNotAsRequested().catch(error => console.error('reportTagSavesNotStored: reportTagAssignsNotAsRequested failed:', error));
    const notStored = tagSavesNotStored.splice(0);
    if (!notStored.length) return;

    const lines = notStored.map(({ key, tagId, assign }) => {
        const tagName = escapeHtml(String(tagsStore.get(tagId)?.name ?? tagId));
        const entityName = escapeHtml(String(nameOfKey(key)));
        return assign ? t`'${tagName}' was not added to ${entityName}` : t`'${tagName}' was not removed from ${entityName}`;
    });
    toastr.error(lines.join('<br />'), t`Tags could not be saved`, { escapeHtml: false, timeOut: 0, extendedTimeOut: 0 });

    rereadResidentEntityTagIds(notStored.map(x => x.key).filter(onlyUnique))
        .catch(error => console.error('reportTagSavesNotStored: rereadResidentEntityTagIds failed:', error));
}

/**
 * @param {string} key
 * @param {string} tagId
 * @returns {boolean}
 */
function assignTagLocally(key, tagId) {
    const ids = resolveTagIdsArray(key);
    if (!ids || ids.includes(tagId)) return false;
    ids.push(tagId);
    invalidateCharactersFuseIndex();
    invalidateGroupsFuseIndex();
    return true;
}

/**
 * @param {string} key
 * @param {string} tagId
 * @returns {boolean}
 */
function unassignTagLocally(key, tagId) {
    const ids = resolveTagIdsArray(key);
    if (!ids) return false;
    const idx = ids.indexOf(tagId);
    if (idx === -1) return false;
    ids.splice(idx, 1);
    const overrides = tagUseOverrides.get(key);
    if (overrides && Object.hasOwn(overrides, tagId)) {
        const rest = { ...overrides };
        delete rest[tagId];
        tagUseOverrides.set(key, rest);
    }
    invalidateCharactersFuseIndex();
    invalidateGroupsFuseIndex();
    return true;
}

/**
 * @param {string} key
 * @param {string} tagId
 */
function redrawTagsOfKey(key, tagId) {
    redrawAfterTagChange([tagId], new Set([key]));
    if (getTagKey() === key) {
        if (selected_group) applyTagsOnGroupSelect(); else applyTagsOnCharacterSelect();
    }
    applyCharacterTagsToMessageDivs();
}

/**
 * @param {string} key
 * @param {string} tagId
 * @returns {() => Promise<boolean>}
 */
function queueAssignSave(key, tagId) {
    return queueTagSave(key, async () => {
        const assignment = await assignTagOnServer(key, tagId);
        if (assignment?.assigned === tagId) {
            if (!assignment.defined && storedTagFields.has(tagId)) {
                tagAssignsNotAsRequested.push({ key, tagId, tagName: String(tagsStore.get(tagId)?.name ?? tagId), assigned: tagId });
            }
            return true;
        }
        if (assignment) {
            tagAssignsNotAsRequested.push({ key, tagId, tagName: String(tagsStore.get(tagId)?.name ?? tagId), assigned: assignment.assigned });
        } else {
            tagSavesNotStored.push({ key, tagId, assign: true });
        }
        if (!resolveTagIdsArray(key)) return false;
        if (unassignTagLocally(key, tagId)) redrawTagsOfKey(key, tagId);
        return false;
    });
}

/**
 * @param {string} key
 * @param {string} tagId
 * @returns {() => Promise<boolean>}
 */
function queueUnassignSave(key, tagId) {
    return queueTagSave(key, async () => {
        if (await unassignTagOnServer(key, tagId)) return true;
        tagSavesNotStored.push({ key, tagId, assign: false });
        if (!tagsStore.has(tagId)) return false;
        if (assignTagLocally(key, tagId)) redrawTagsOfKey(key, tagId);
        return false;
    });
}

/**
 * @param {string} key
 * @returns {Promise<string[] | null>}
 */
async function readEntityTagIds(key) {
    const cached = resolveTagIdsArray(key);
    if (cached) return [...cached];
    const tagIdsByKey = await fetchTags('/api/tags/for', { ids: [key] });
    if (!tagIdsByKey) return null;
    const ids = tagIdsByKey[key];
    return Array.isArray(ids) ? ids.filter(id => typeof id === 'string') : [];
}

/**
 * @param {string} key
 * @param {string[]} tagIds
 * @param {boolean} assign
 * @returns {Promise<boolean>}
 */
async function saveTagsOnUncachedKey(key, tagIds, assign) {
    const current = await readEntityTagIds(key);
    if (!current) {
        toastr.error(t`The server could not be asked which tags it has.`, t`Tags could not be saved`);
        return false;
    }
    let storedAny = false;
    for (const tagId of tagIds) {
        if (current.includes(tagId) === assign) continue;
        const task = assign ? queueAssignSave(key, tagId) : queueUnassignSave(key, tagId);
        if (await task()) storedAny = true;
    }
    if (storedAny) printCharactersDebounced();
    return storedAny;
}

/**
 * @param {string} key
 * @param {string} tagId
 * @returns {boolean}
 */
function assignTagToKey(key, tagId) {
    const change = assignTagLocally(key, tagId);
    if (change) queueAssignSave(key, tagId)();
    return change;
}

/**
 * @param {string} key
 * @param {string} tagId
 * @returns {boolean}
 */
function unassignTagFromKey(key, tagId) {
    const change = unassignTagLocally(key, tagId);
    if (change) queueUnassignSave(key, tagId)();
    return change;
}

function setKeyTagIds(key, tagIds) {
    const ids = resolveTagIdsArray(key);
    if (!ids) return;
    const oldSet = new Set(ids);
    const newSet = new Set(tagIds);
    const addedIds = tagIds.filter(id => !oldSet.has(id));
    const removedIds = ids.filter(id => !newSet.has(id));
    ids.length = 0;
    ids.push(...tagIds);
    invalidateCharactersFuseIndex();
    invalidateGroupsFuseIndex();
    const tasks = [
        ...addedIds.map(tagId => queueAssignSave(key, tagId)),
        ...removedIds.map(tagId => queueUnassignSave(key, tagId)),
    ];
    runWithConcurrency(tasks, task => task());
}

function removeKeyTagIds(key) {
    const ids = resolveTagIdsArray(key);
    if (!ids) return;
    const removedIds = [...ids];
    ids.length = 0;
    invalidateCharactersFuseIndex();
    invalidateGroupsFuseIndex();
    runWithConcurrency(removedIds.map(tagId => queueUnassignSave(key, tagId)), task => task());
}

onAnyEntityStoreChange(store => {
    if (store === groupsStore) publishGroupTags();
    if (store === charactersStore) publishCharacterTags();
    if (store === tagsStore) return;
    scheduleTagSweep();
});

/** @type {Map<string, Record<string, any>>} */
const storedTagFields = new Map();

/**
 * @param {any} tag
 * @returns {tag is Tag}
 */
function isTagObject(tag) {
    return !!tag && typeof tag === 'object' && typeof tag.id === 'string' && tag.id !== '';
}

/**
 * @param {any} value
 * @returns {boolean}
 */
function isStorableTagValue(value) {
    return value !== undefined && typeof value !== 'function' && typeof value !== 'symbol';
}

/**
 * @param {any} a
 * @param {any} b
 */
function sameTagValue(a, b) {
    if (a === b) return true;
    if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object') return false;
    return JSON.stringify(a) === JSON.stringify(b);
}

/**
 * @param {Record<string, any>} fields
 * @returns {Record<string, any>}
 */
function copyTagFields(fields) {
    /** @type {Record<string, any>} */
    const copy = {};
    for (const [key, value] of Object.entries(fields)) {
        if (key === 'filter_state' || !isStorableTagValue(value)) continue;
        copy[key] = value !== null && typeof value === 'object' ? JSON.parse(JSON.stringify(value)) : value;
    }
    return copy;
}

/** @param {Tag} tag */
function noteStoredTag(tag) {
    if (isTagObject(tag)) storedTagFields.set(tag.id, copyTagFields(tag));
}

/**
 * @param {Tag} tag
 */
function addStoredTag(tag) {
    tags.push(tag);
    tagsStore.byId.set(tag.id, tag);
    noteStoredTag(tag);
    scheduleTagSweep();
}

const TAG_SWEEP_DELAY_MS = 2000;
/** @type {ReturnType<typeof setTimeout> | null} */
let tagSweepTimer = null;

function scheduleTagSweep() {
    if (tagSweepTimer !== null) return;
    tagSweepTimer = setTimeout(() => {
        tagSweepTimer = null;
        sweepCachedTags();
    }, TAG_SWEEP_DELAY_MS);
}

/**
 * @returns {Set<string>}
 */
function tagIdsInUse() {
    /** @type {Set<string>} */
    const ids = new Set();
    for (const [, tagIds] of allTagIdsEntries()) {
        for (const id of tagIds) ids.add(id);
    }
    for (const row of viewTagList?.rows ?? []) ids.add(row.id);
    document.querySelectorAll('.tag[id], [tagid]').forEach((el) => {
        const id = el.getAttribute('data-tag-id') ?? el.getAttribute('tagid') ?? el.id;
        if (id) ids.add(id);
    });
    for (const helper of tagFilterHelpers()) {
        const data = helper.getFilterData(FILTER_TYPES.TAG);
        for (const id of [...(data?.selected ?? []), ...(data?.excluded ?? [])]) ids.add(id);
    }
    for (const id of groupDraftTagIds()) ids.add(id);
    for (const id of characterTagDraft) ids.add(id);
    for (const id of tagIdsBeingCreated) ids.add(id);
    for (const tagIds of uncachedRowsOnScreen().values()) for (const id of tagIds) ids.add(id);
    return ids;
}

function sweepCachedTags() {
    const inUse = tagIdsInUse();
    /** @type {string[]} */
    const letGo = [];
    let write = 0;
    for (const tag of tags) {
        const keep = !isTagObject(tag) || inUse.has(tag.id) || !storedTagFields.has(tag.id) || tagFieldsChangedOnObject(tag).patch !== null;
        if (keep) tags[write++] = tag;
        else letGo.push(tag.id);
    }
    if (!letGo.length) return;
    tags.length = write;
    for (const id of letGo) storedTagFields.delete(id);
    tagsStore.reindex();
    invalidateTagsFuseIndex();
    invalidateCharactersFuseIndex();
    invalidateGroupsFuseIndex();
}

/**
 * @param {string} id
 * @param {Record<string, any>} fields
 */
function noteStoredTagFields(id, fields) {
    const stored = storedTagFields.get(id);
    if (stored) Object.assign(stored, copyTagFields(fields));
}

/**
 * @param {Tag} tag
 * @returns {{ patch: Record<string, any> | null, lacksStoredField: boolean }}
 */
function tagFieldsChangedOnObject(tag) {
    const stored = storedTagFields.get(tag.id);
    /** @type {Record<string, any> | null} */
    let patch = null;
    for (const key of Object.keys(tag)) {
        const value = tag[key];
        if (key === 'id' || key === 'thing' || key === 'filter_state' || !isStorableTagValue(value)) continue;
        if (sameTagValue(value, stored[key])) continue;
        patch ??= {};
        patch[key] = value;
    }
    const lacksStoredField = Object.keys(stored).some(key => !Object.hasOwn(tag, key));
    return { patch, lacksStoredField };
}

/** @type {Set<string>} */
const tagIdsBeingCreated = new Set();

/**
 * @param {string} tagId
 * @param {{replaceWithId?: string}} [options]
 * @returns {string[]}
 */
function removeTagIdLocally(tagId, { replaceWithId } = {}) {
    const affectedKeys = [];
    for (const [key, ids] of allTagIdsEntries()) {
        const idx = ids.indexOf(tagId);
        if (idx === -1) continue;
        ids.splice(idx, 1);
        affectedKeys.push(key);
        if (replaceWithId && !ids.includes(replaceWithId)) ids.push(replaceWithId);
    }
    invalidateCharactersFuseIndex();
    invalidateGroupsFuseIndex();
    return affectedKeys;
}

function rebuildTagStores() {
    tagsStore = new TagStore(tags);

    tagsStore.onChange(() => {
        publishGroupTags();
        publishCharacterTags();
        invalidateTagsFuseIndex();
        invalidateCharactersFuseIndex();
        invalidateGroupsFuseIndex();
    });

    storedTagFields.clear();
    for (const tag of tags) {
        if (!isTagObject(tag)) continue;
        noteStoredTag(tag);
    }
}

const TAG_REJECTION_REASONS = {
    exists: 'already exists',
    deleted: 'was deleted',
    missing: 'no longer exists',
    unreadable: 'stored copy is unreadable',
    same: 'is the tag itself',
};

/**
 * @param {{ id: string, reason: string }[]} rejected
 * @param {Tag} tag
 * @param {string} title
 */
function warnRejectedTags(rejected, tag, title) {
    if (!rejected?.length) return;
    const lines = rejected.map(r => `${escapeHtml(tag.name)}: ${TAG_REJECTION_REASONS[r.reason]}`);
    toastr.warning(`Tag not saved:<br />${lines.join('<br />')}`, title, { escapeHtml: false });
}

/**
 * @param {Tag} tag
 * @param {object} [options]
 * @param {boolean} [options.freeName]
 * @returns {Promise<'stored' | 'rejected' | 'failed'>}
 */
async function createTagOnServer(tag, { freeName = false } = {}) {
    tagIdsBeingCreated.add(tag.id);
    try {
        const response = await fetch('/api/tags/create', {
            method: 'POST',
            headers: getRequestHeaders(),
            body: JSON.stringify(freeName ? { tag: tagDefinitionToStore(tag), freeName } : { tag: tagDefinitionToStore(tag) }),
            cache: 'no-cache',
        });

        if (!response.ok) {
            throw new Error(`Failed to create tag: ${response.statusText}`);
        }

        const tagWrite = await response.json();
        setTagNameStyles(tagWrite);
        const { rejected, tag: stored } = tagWrite;
        const reason = rejected?.[0]?.reason;
        if (!reason && isTagObject(stored)) Object.assign(tag, stored);
        if (!reason || reason === 'exists') {
            addStoredTag(tag);
            invalidateTagsFuseIndex();
            invalidateCharactersFuseIndex();
            invalidateGroupsFuseIndex();
        }
        if (!reason) return 'stored';
        warnRejectedTags(rejected, tag, t`Creating Tag`);
        if (reason === 'exists') await resyncRejectedTag(tag.id);
        return 'rejected';
    } catch (error) {
        console.error(`Error creating tag ${tag?.id}:`, error);
        return 'failed';
    } finally {
        tagIdsBeingCreated.delete(tag.id);
    }
}

/** @type {Map<string, { valueToSend: any }>} */
const tagFieldEditsInFlight = new Map();

/**
 * @param {string} id
 * @param {string} field
 * @param {any} value
 * @param {(stored: any) => void} [onStored]
 * @returns {Promise<'stored' | 'rejected' | 'failed' | 'unchanged' | 'waiting'>}
 */
async function storeTagField(id, field, value, onStored) {
    const key = `${id}\n${field}`;
    const inFlight = tagFieldEditsInFlight.get(key);
    if (inFlight) {
        inFlight.valueToSend = value;
        return 'waiting';
    }

    const state = { valueToSend: value };
    tagFieldEditsInFlight.set(key, state);
    try {
        /** @type {'stored' | 'rejected' | 'failed' | 'unchanged'} */
        let outcome = 'unchanged';
        for (;;) {
            const tag = tagsStore.get(id);
            const sending = state.valueToSend;
            if (!tag || sameTagValue(sending, tag[field])) return outcome;
            outcome = await editTagOnServer(id, { [field]: sending }, tag, () => {
                const current = tagsStore.get(id);
                if (!current) return;
                current[field] = sending;
                noteStoredTagFields(id, { [field]: sending });
                onStored?.(sending);
                TAG_FIELD_REDRAWS[field]?.(current);
            });
            if (outcome !== 'stored') return outcome;
        }
    } finally {
        tagFieldEditsInFlight.delete(key);
    }
}

/**
 * @param {string} id
 * @param {string} notSaved
 */
function tellTagEditFailed(id, notSaved) {
    const name = tagsStore.get(id)?.name ?? id;
    toastr.error(`${escapeHtml(String(name))}: ${escapeHtml(notSaved)}<br />${t`Check the server connection and try again.`}`, t`Tag could not be saved`, { escapeHtml: false });
}

/**
 * @param {string} id
 * @param {Partial<Tag>} patch
 * @param {Tag} tag
 * @param {() => void} [applyStored]
 * @returns {Promise<'stored' | 'rejected' | 'failed'>}
 */
async function editTagOnServer(id, patch, tag, applyStored) {
    const before = folderEntrySignaturesOf([id]);
    try {
        const response = await fetch('/api/tags/edit', {
            method: 'POST',
            headers: getRequestHeaders(),
            body: JSON.stringify({ id, patch }),
            cache: 'no-cache',
        });

        if (!response.ok) {
            throw new Error(`Failed to edit tag: ${response.statusText}`);
        }

        const { rejected } = await response.json();
        if (!rejected?.length) applyStored?.();
        warnRejectedTags(rejected, tag, 'Editing Tag');
        if (rejected?.length) {
            await resyncRejectedTag(id);
            return 'rejected';
        }
        await eventSource.emit(event_types.SETTINGS_UPDATED);
        refreshUsedTagBars();
        folderEntriesChangedFrom(before);
        return 'stored';
    } catch (error) {
        console.error(`Error editing tag ${id}:`, error);
        return 'failed';
    }
}

const TAG_REQUEST_MAX_IDS = 500;

/**
 * @param {object} body
 * @returns {Promise<{ rows?: Tag[], cursor?: string | null, more?: boolean, counts?: Record<string, number>, approximate?: string[], hash?: string, unchanged?: boolean, rest?: { count: number, more: boolean } } | 'invalid-cursor' | null>}
 */
async function postTagQuery(body) {
    try {
        const response = await fetch('/api/tags/query', {
            method: 'POST',
            headers: getRequestHeaders(),
            body: JSON.stringify(body),
            cache: 'no-cache',
        });
        const reason = response.ok ? null : (await response.clone().json().catch(() => null))?.reason;
        if (response.status === 400 && reason === 'invalid-cursor') return 'invalid-cursor';
        if (!response.ok) throw new Error(response.statusText);
        const tagPage = await response.json();
        if (tagPage?.unchanged !== true && !Array.isArray(tagPage?.rows)) throw new Error('response has no rows');
        setTagNameStyles(tagPage);
        return tagPage;
    } catch (error) {
        console.error('Error reading a page of tags:', error);
        return null;
    }
}

/**
 * @param {string} path
 * @param {object} body
 * @returns {Promise<any>}
 */
async function fetchTags(path, body) {
    const response = await fetch(path, {
        method: 'POST',
        headers: getRequestHeaders(),
        body: JSON.stringify(body),
        cache: 'no-cache',
    });
    if (!response.ok) {
        console.error(`${path} failed: ${response.statusText}`);
        return null;
    }
    const tagLookup = await response.json();
    setTagNameStyles(tagLookup);
    takeInMergedTags(tagLookup?.merged);
    return tagLookup;
}

const TAG_FIELD_REDRAWS = {
    /** @param {Tag} tag */
    name: (tag) => {
        publishGroupTags();
        publishCharacterTags();
        $(`.tag[id="${tag.id}"] .tag_name`).filter((_, el) => !el.closest('[data-assigned-tags], [data-solid-tags]')).text(tag.name);
        publishViewTagList(viewTagList);
        redrawUncachedRows();
    },
    /** @param {Tag} tag */
    folder_type: (tag) => {
        publishViewTagList(viewTagList);
        printCharactersDebounced();
    },
    /** @param {Tag} tag */
    is_hidden_on_character_card: (tag) => {
        publishViewTagList(viewTagList);
        redrawRowsAfterTagHiddenChange(tag.id);
    },
    personal: () => {
        publishViewTagList(viewTagList);
        publishCharacterTags();
    },
    sort_order: () => redrawAfterTagSortOrderChange(),
};

/**
 * @param {string} id
 */
async function resyncRejectedTag(id) {
    const tagLookup = await fetchTags('/api/tags/by-ids', { ids: [id] });
    if (!tagLookup || !Array.isArray(tagLookup.tags)) {
        console.error(`resyncRejectedTag: /api/tags/by-ids failed for ${id}`);
        return;
    }

    const serverTag = tagLookup.tags.find(t => t?.id === id);
    if (serverTag) {
        await replaceTagFromServer(id, serverTag);
    } else {
        const target = tagLookup.merged?.[id];
        await dropTagLocally(id, typeof target === 'string' ? { replaceWithId: target } : {});
    }
}

/**
 * @param {Tag} local
 * @param {Tag} serverTag
 */
function takeServerTagFields(local, serverTag) {
    // filter_state is page-local; keep it rather than taking the server's.
    const hadFilterState = Object.hasOwn(local, 'filter_state');
    const filterState = local.filter_state;
    for (const key of Object.keys(local)) {
        if (!Object.hasOwn(serverTag, key)) delete local[key];
    }
    Object.assign(local, serverTag);
    if (hadFilterState) local.filter_state = filterState; else delete local.filter_state;
    noteStoredTag(local);
}

/**
 * @param {string[]} ids
 * @returns {Promise<boolean>}
 */
async function readTagDefinitionsFromServer(ids) {
    let changed = false;
    try {
        for (let i = 0; i < ids.length; i += TAG_REQUEST_MAX_IDS) {
            const tagLookup = await fetchTags('/api/tags/by-ids', { ids: ids.slice(i, i + TAG_REQUEST_MAX_IDS) });
            if (!tagLookup || !Array.isArray(tagLookup.tags)) return false;
            for (const serverTag of tagLookup.tags) {
                if (!serverTag || typeof serverTag.id !== 'string') continue;
                const local = tagsStore.get(serverTag.id);
                if (local) {
                    takeServerTagFields(local, serverTag);
                } else {
                    addStoredTag(serverTag);
                }
                changed = true;
            }
            tagsStore.reindex();
        }
        return true;
    } finally {
        if (changed) {
            invalidateTagsFuseIndex();
            invalidateCharactersFuseIndex();
            invalidateGroupsFuseIndex();
        }
    }
}

/**
 * @param {string} id
 * @param {Tag} serverTag
 */
async function replaceTagFromServer(id, serverTag) {
    const local = tagsStore.get(id);
    if (!local) return;

    const old = { ...local };
    takeServerTagFields(local, serverTag);

    invalidateTagsFuseIndex();
    invalidateCharactersFuseIndex();
    invalidateGroupsFuseIndex();

    let anyDiffered = false;
    for (const [field, redraw] of Object.entries(TAG_FIELD_REDRAWS)) {
        if (old[field] === local[field]) continue;
        anyDiffered = true;
        redraw(local);
    }
    if (anyDiffered) applyCharacterTagsToMessageDivs();
}

/**
 * @param {string} fromId
 * @param {string} [toId]
 * @returns {{ hadFilter: boolean, moved: boolean }}
 */
function moveTagFilters(fromId, toId) {
    let hadFilter = false;
    let moved = true;
    for (const helper of tagFilterHelpers()) {
        const { selected, excluded } = helper.getFilterData(FILTER_TYPES.TAG);
        const store = tagFiltersStore(helper);
        if (store) saveTagFilterState(store, fromId, 'UNDEFINED');

        let changed = false;
        for (const [state, list] of /** @type {[string, string[]][]} */ ([['SELECTED', selected], ['EXCLUDED', excluded]])) {
            if (!Array.isArray(list)) continue;
            const index = list.indexOf(fromId);
            if (index === -1) continue;
            list.splice(index, 1);
            changed = true;
            if (!toId || selected?.includes(toId) || excluded?.includes(toId)) {
                moved = false;
                continue;
            }
            list.push(toId);
            if (store) saveTagFilterState(store, toId, state);
        }
        if (changed) {
            hadFilter = true;
            helper.setFilterData(FILTER_TYPES.TAG, { selected, excluded });
        }
    }
    return { hadFilter, moved: hadFilter && moved };
}

/**
 * @param {{ id: string, replaceWithId?: string }[]} drops
 * @returns {Promise<Map<string, { hadFilter: boolean, moved: boolean }>>}
 */
async function dropTagsLocally(drops) {
    /** @type {Map<string, { hadFilter: boolean, moved: boolean }>} */
    const filters = new Map();
    if (!drops.length) return filters;
    const reachesFolderEntries = drops.some(({ id }) => folderEntrySignature(id) !== '' || showsFolderEntry(id));
    const needsFullRedraw = tagChangeAffectsCurrentView(drops.flatMap(({ id, replaceWithId }) => replaceWithId ? [id, replaceWithId] : [id]));
    const affectedRowKeys = needsFullRedraw ? null : getRenderedKeysWithAnyTag(new Set(drops.map(({ id }) => id)));

    const dropped = new Set(drops.map(({ id }) => id));
    /** @type {Set<string>} */
    const carriers = new Set(getRenderedKeysWithAnyTag(dropped));
    let cachedDefinition = false;
    for (const { id, replaceWithId } of drops) {
        for (const key of removeTagIdLocally(id, { replaceWithId })) carriers.add(key);
        filters.set(id, moveTagFilters(id, replaceWithId));
        storedTagFields.delete(id);
        if (tagsStore.has(id)) cachedDefinition = true;
    }

    if (cachedDefinition) {
        let write = 0;
        for (const tag of tags) {
            if (!dropped.has(tag.id)) tags[write++] = tag;
        }
        tags.length = write;
        tagsStore.reindex();
        invalidateTagsFuseIndex();
        invalidateCharactersFuseIndex();
        invalidateGroupsFuseIndex();
    }

    for (const { id } of drops) {
        $(`.tag[id="${id}"]`).filter((_, el) => !el.closest('[data-assigned-tags], [data-solid-tags]')).remove();
        if (viewTagList) viewTagList.rows = viewTagList.rows.filter(row => row.id !== id);
    }
    groupTagDraft = [...new Set(groupTagDraft.flatMap(id => {
        const drop = drops.find(drop => drop.id === id);
        return drop ? drop.replaceWithId ? [drop.replaceWithId] : [] : [id];
    }))];
    characterTagDraft = [...new Set(characterTagDraft.flatMap(id => {
        const drop = drops.find(drop => drop.id === id);
        return drop ? drop.replaceWithId ? [drop.replaceWithId] : [] : [id];
    }))];
    characterTagDraftUses = switchesAfterDrops(characterTagDraftUses, drops);
    // The server carries a merged-away tag's switches onto its target (LibraryTags.tagState); read them again.
    forgetTagUses(null);
    publishCharacterTags();
    publishGroupTags();
    publishViewTagList(viewTagList);
    refreshUsedTagBars();
    if (reachesFolderEntries) onFolderListChanged();
    printTagFilters();
    if (needsFullRedraw) {
        printCharactersDebounced();
    } else {
        updateEntityRowTags(affectedRowKeys);
    }
    applyCharacterTagsToMessageDivs();

    if (carriers.size) await rereadResidentEntityTagIds([...carriers]);
    return filters;
}

/**
 * `dropTagsLocally()` for a single tag.
 * @param {string} id
 * @param {{ replaceWithId?: string }} [options]
 * @returns {Promise<{ hadFilter: boolean, moved: boolean }>} result of `moveTagFilters()` for `id`
 */
async function dropTagLocally(id, { replaceWithId } = {}) {
    return (await dropTagsLocally([{ id, replaceWithId }])).get(id);
}

/**
 * Entity keys whose re-read was discarded because one of this tab's tag saves for them was pending, or completed after
 * the read started. Re-read once `tagSavesPending` reaches 0.
 * @type {Set<string>}
 */
const tagRereadsWaiting = new Set();

function rereadEntitiesLeftWaiting() {
    if (!tagRereadsWaiting.size) return;
    const keys = [...tagRereadsWaiting];
    tagRereadsWaiting.clear();
    rereadResidentEntityTagIds(keys).catch(error => console.error('rereadEntitiesLeftWaiting: rereadResidentEntityTagIds failed:', error));
}

/** @returns {Map<string, string[]>} */
function uncachedRowsOnScreen() {
    return getUncachedRowTagIds();
}

/**
 * @param {string[]} [onlyKeys]
 * @returns {Promise<boolean>}
 */
async function rereadResidentEntityTagIds(onlyKeys) {
    const uncachedRows = uncachedRowsOnScreen();
    const keys = onlyKeys
        ? onlyKeys.filter(key => resolveTagIdsArray(key) || uncachedRows.has(key))
        : onScreenEntityKeys(uncachedRows);

    /** @type {Set<string>} */
    const changedTagIds = new Set();
    /** @type {Set<string>} */
    const changedKeys = new Set();
    /** @type {Set<string>} */
    const unknownTagIds = new Set();
    /** @type {Map<string, { serverIds: string[], fetchStamp: number }>} */
    const uncachedRowsToRedraw = new Map();

    try {
        for (let i = 0; i < keys.length; i += TAG_REQUEST_MAX_IDS) {
            const fetchStamp = tagFetchStamp();
            const tagIdsByKey = await fetchTags('/api/tags/for', { ids: keys.slice(i, i + TAG_REQUEST_MAX_IDS) });
            if (!tagIdsByKey) {
                console.error('rereadResidentEntityTagIds: /api/tags/for failed');
                return false;
            }
            for (const [key, serverIds] of Object.entries(tagIdsByKey)) {
                if (!Array.isArray(serverIds)) continue;
                const ids = resolveTagIdsArray(key);
                const rowIds = ids ? undefined : uncachedRows.get(key);
                if (!ids && !rowIds) continue;
                if (!isFetchedTagIdsCurrent(key, fetchStamp)) {
                    tagRereadsWaiting.add(key);
                    continue;
                }
                for (const tagId of serverIds) {
                    if (!tagsStore.has(tagId)) unknownTagIds.add(tagId);
                }
                if (rowIds) {
                    if (rowIds.length === serverIds.length && rowIds.every((tagId, i) => tagId === serverIds[i])) continue;
                    uncachedRowsToRedraw.set(key, { serverIds, fetchStamp });
                    for (const tagId of [...rowIds, ...serverIds]) changedTagIds.add(tagId);
                    continue;
                }
                heldTagIdsRead(key, fetchStamp);
                if (ids.length === serverIds.length && ids.every((tagId, i) => tagId === serverIds[i])) continue;

                const serverSet = new Set(serverIds);
                const localSet = new Set(ids);
                const added = serverIds.filter(tagId => !localSet.has(tagId));
                const removed = ids.filter(tagId => !serverSet.has(tagId));
                ids.splice(0, ids.length, ...serverIds);
                if (!added.length && !removed.length) continue;
                changedKeys.add(key);
                for (const tagId of [...added, ...removed]) changedTagIds.add(tagId);
            }
        }

        const toFetch = [...unknownTagIds];
        for (let i = 0; i < toFetch.length; i += TAG_REQUEST_MAX_IDS) {
            const tagLookup = await fetchTags('/api/tags/by-ids', { ids: toFetch.slice(i, i + TAG_REQUEST_MAX_IDS) });
            if (!tagLookup || !Array.isArray(tagLookup.tags)) {
                console.error('rereadResidentEntityTagIds: /api/tags/by-ids failed');
                return false;
            }
            mergeServerTagDefinitions(tagLookup.tags);
        }
        if (keys.some(key => tagUseOverrides.has(key))) onTagUsesChanged(keys);
        return true;
    } finally {
        for (const [key, { serverIds, fetchStamp }] of uncachedRowsToRedraw) {
            setUncachedRowTagIds(key, serverIds, fetchStamp);
        }
        if (uncachedRowsToRedraw.size && !changedKeys.size) {
            if (tagChangeAffectsCurrentView([...changedTagIds])) printCharactersDebounced();
            refreshUsedTagBars();
        }
        if (changedKeys.size) {
            invalidateCharactersFuseIndex();
            invalidateGroupsFuseIndex();
            redrawAfterTagChange([...changedTagIds], changedKeys);
            refreshUsedTagBars();
            const openKey = getTagKey();
            if (openKey !== null && changedKeys.has(String(openKey))) {
                if (selected_group) applyTagsOnGroupSelect(); else applyTagsOnCharacterSelect();
            }
            applyCharacterTagsToMessageDivs();
        }
        if (tagSavesPending === 0) rereadEntitiesLeftWaiting();
    }
}

/**
 * This tab's position in the server's character and group tag logs (/api/tags/assignment-changes).
 * null when unknown; the next request then triggers a full re-read.
 * @type {{ sinceSeq: number, sinceGroupsVersion: number } | null}
 */
let entityTagChangesCursor = null;
let entityTagChangesAskQueued = false;
/** @type {Promise<void>} */
let entityTagChangesChain = Promise.resolve();

/**
 * Syncs tags of resident characters and groups: pages through /api/tags/assignment-changes from
 * `entityTagChangesCursor` and re-reads the resident entities listed. If the server can't answer, or more log rows
 * remain than there are resident entities, re-reads all resident entities instead. A failed request leaves the cursor
 * unchanged, so the next call retries the same range.
 */
async function takeInEntityTagChanges() {
    for (;;) {
        const page = await fetchTags('/api/tags/assignment-changes', entityTagChangesCursor ?? {});
        if (!page || typeof page.seq !== 'number' || typeof page.groupsVersion !== 'number') return;

        const rowsLeft = (page.endSeq - page.seq) + (page.endGroupsVersion - page.groupsVersion);
        if (page.reset || (page.hasMore && rowsLeft > onScreenEntityKeys(uncachedRowsOnScreen()).length)) {
            if (await rereadResidentEntityTagIds()) {
                entityTagChangesCursor = { sinceSeq: page.endSeq, sinceGroupsVersion: page.endGroupsVersion };
            }
            refreshViewTagList();
            refreshUsedTagBars();
            return;
        }

        const uncachedRows = uncachedRowsOnScreen();
        const cached = (Array.isArray(page.ids) ? page.ids : []).filter(key => typeof key === 'string' && (resolveTagIdsArray(key) || uncachedRows.has(key)));
        if (cached.length && !await rereadResidentEntityTagIds(cached)) return;
        entityTagChangesCursor = { sinceSeq: page.seq, sinceGroupsVersion: page.groupsVersion };
        if (Array.isArray(page.ids) && page.ids.length) {
            refreshViewTagList();
            refreshUsedTagBars();
        }
        if (!page.hasMore) return;
    }
}

export function onEntityTagsChanged() {
    if (!tagsLoadedOnce || entityTagChangesAskQueued) return;
    entityTagChangesAskQueued = true;
    entityTagChangesChain = entityTagChangesChain.then(() => {
        entityTagChangesAskQueued = false;
        return takeInEntityTagChanges();
    }).catch(error => console.error('takeInEntityTagChanges failed:', error));
}

/**
 * Deletes tag `id` on the server, assigning `mergeInto` to every entity that had it. Does not touch local state.
 * @param {string} id
 * @param {string | null} mergeInto
 * @returns {Promise<{ rejected: { id: string, reason: string }[], mergedInto: string | null, target: Tag | null } | null>}
 *   the /api/tags/delete response, or null if the request failed
 */
async function deleteTagOnServer(id, mergeInto) {
    try {
        const response = await fetch('/api/tags/delete', {
            method: 'POST',
            headers: getRequestHeaders(),
            body: JSON.stringify({ id, mergeInto }),
            cache: 'no-cache',
        });

        if (!response.ok) {
            throw new Error(`Failed to delete tag: ${response.statusText}`);
        }

        const tagWrite = await response.json();
        setTagNameStyles(tagWrite);
        const { rejected, mergedInto, target } = tagWrite;
        return { rejected: rejected ?? [], mergedInto: mergedInto ?? null, target: target ?? null };
    } catch (error) {
        console.error(`Error deleting tag ${id}:`, error);
        return null;
    }
}

/**
 * Runs `worker` over `items` in fixed-size chunks, awaiting each chunk before starting the next.
 * @template T
 * @param {T[]} items
 * @param {(item: T) => Promise<any>} worker
 * @param {number} [chunkSize=8]
 * @returns {Promise<void>}
 */
async function runWithConcurrency(items, worker, chunkSize = 8) {
    for (let i = 0; i < items.length; i += chunkSize) {
        const chunk = items.slice(i, i + chunkSize);
        await Promise.all(chunk.map(worker));
    }
}

/**
 * Patches the row on completion because this races a concurrent `/api/characters/query` re-render: a non-resident
 * row (common under `lazyLoadCharacters`) has no other source of truth and would otherwise permanently show as
 * untagged if the redraw wins the race.
 * @param {string} id Character avatar or group id (an entity key)
 * @param {string} tagId
 * @returns {Promise<{ assigned: string | null, defined: boolean } | null>} null if the request failed; else the
 *   /api/tags/assign response: the tag id actually assigned, and whether the server defines `tagId`
 */
async function assignTagOnServer(id, tagId) {
    try {
        const response = await fetch('/api/tags/assign', {
            method: 'POST',
            headers: getRequestHeaders(),
            body: JSON.stringify({ id, tagId }),
            cache: 'no-cache',
        });
        if (!response.ok) {
            throw new Error(`Failed to assign tag: ${response.statusText}`);
        }
        const assignment = await response.json();
        updateEntityRowTags([id]);
        return { assigned: assignment.assigned ?? null, defined: assignment.defined !== false };
    } catch (error) {
        console.error(`Error assigning tag ${tagId} to ${id}:`, error);
        return null;
    }
}

/**
 * Same race-patching behavior as assignTagOnServer(). Unassigning an unknown/already-untagged id is a harmless
 * server-side no-op, so this is also safe to call redundantly.
 * @param {string} id Character avatar or group id (an entity key)
 * @param {string} tagId
 * @returns {Promise<boolean>} whether the server stored the change
 */
async function unassignTagOnServer(id, tagId) {
    try {
        const response = await fetch('/api/tags/unassign', {
            method: 'POST',
            headers: getRequestHeaders(),
            body: JSON.stringify({ id, tagId }),
            cache: 'no-cache',
        });
        if (!response.ok) {
            throw new Error(`Failed to unassign tag: ${response.statusText}`);
        }
        updateEntityRowTags([id]);
        return true;
    } catch (error) {
        console.error(`Error unassigning tag ${tagId} from ${id}:`, error);
        return false;
    }
}

/**
 * Indicates whether a given tag is defined as a folder. Meaning it's neither undefined nor 'NONE'.
 *
 * @param {Tag} tag - The tag to check
 * @returns {boolean} Whether it's a tag folder
 */
function isBogusFolder(tag) {
    return tag?.folder_type !== undefined && tag.folder_type !== TAG_FOLDER_DEFAULT_TYPE;
}

/**
 * Folder tags selected in `filter`.
 * @param {FilterHelper} filter
 * @return {Tag[]}
 */
function getOpenBogusFolders(filter) {
    return filter.getFilterData(FILTER_TYPES.TAG)?.selected
        .map(tagId => tagsStore.get(tagId))
        .filter(isBogusFolder) ?? [];
}

/**
 * @param {string} tagId
 * @returns {boolean} whether any character list shows `tagId` as a folder entry or has it open
 */
function showsFolderEntry(tagId) {
    return characterLists().some(list => list.folders.shows(tagId));
}

/** Notifies character lists that the set, types, names or order of folders may have changed. */
function onFolderListChanged() {
    for (const list of characterLists()) list.folders.listChanged();
}

/**
 * Signature of the fields folder entries render (folder_type, name, sort_order) for comparison: '' for a tag that isn't
 * a folder, undefined when the tag isn't in `tagsStore`.
 * @param {string} id
 * @returns {string | undefined}
 */
function folderEntrySignature(id) {
    const tag = tagsStore.get(id);
    if (!tag) return undefined;
    return isBogusFolder(tag) ? JSON.stringify([tag.folder_type, tag.name, tag.sort_order]) : '';
}

/**
 * @param {string[]} ids
 * @returns {Map<string, string | undefined>}
 */
function folderEntrySignaturesOf(ids) {
    return new Map(ids.map(id => [id, folderEntrySignature(id)]));
}

/**
 * Calls `onFolderListChanged` if a change to these tags affected a folder.
 * @param {Map<string, string | undefined>} before `folderEntrySignaturesOf()` taken before the change
 */
function folderEntriesChangedFrom(before) {
    const plain = (/** @type {string | undefined} */ signature) => signature === '' || signature === undefined;
    for (const [id, was] of before) {
        const now = folderEntrySignature(id);
        if (showsFolderEntry(id) || (was !== now && !(plain(was) && plain(now)))) {
            onFolderListChanged();
            return;
        }
    }
}

/**
 * Takes every folder out of `list`'s tag filter at once, keeping its other tags.
 * @param {import('./character-list.js').CharacterList} list
 */
function clearTagFilterFolders(list) {
    const folders = new Set(getOpenBogusFolders(list.filter).map(tag => tag.id));
    if (folders.size === 0) return;
    const current = list.filter.getFilterData(FILTER_TYPES.TAG) ?? { selected: [], excluded: [] };
    const store = /** @type {TagFiltersStore} */ (tagFiltersStore(list.filter));
    const saved = savedTagFilters(store);
    saveTagFilters(store, { ...saved, selected: saved.selected.filter(id => !folders.has(id)) });
    list.setFilterFromUser(FILTER_TYPES.TAG, {
        selected: current.selected.filter(id => !folders.has(id)),
        excluded: current.excluded,
    });
    printListTagFilters(list);
}

/**
 * @param {import('./character-list.js').CharacterList} list
 * @param {string} tagId
 * @param {boolean} remove
 */
function chooseTagFilterFolder(list, tagId, remove) {
    const state = remove ? 'UNDEFINED' : 'SELECTED';
    const current = list.filter.getFilterData(FILTER_TYPES.TAG) ?? { selected: [], excluded: [] };
    saveTagFilterState(/** @type {TagFiltersStore} */ (tagFiltersStore(list.filter)), tagId, state);
    list.setFilterFromUser(FILTER_TYPES.TAG, {
        selected: [...current.selected.filter(id => id !== tagId), ...(!remove ? [tagId] : [])],
        excluded: current.excluded.filter(id => id !== tagId),
    });
    printListTagFilters(list);
}

/**
 * Determines the filter state for a tag based on context.
 * For actionable tags: reads from persisted state via filter helper.
 * For regular tags: reads from the filter helper's TAG filter data.
 * @param {FilterHelper} filterHelper - The filter helper for the current context
 * @param {object} tag - The tag object
 * @param {boolean} isFilterActionable - Whether the tag is an actionable filter tag
 * @returns {string} The filter state
 */
function determineTagFilterState(filterHelper, tag, isFilterActionable) {
    if (isFilterActionable) {
        const filterType = getTagIdToFilterType().get(tag.id) || null;
        if (filterType) {
            return filterHelper.getFilterData(filterType) || DEFAULT_FILTER_STATE;
        }
    } else {
        const tagFilterData = filterHelper.getFilterData(FILTER_TYPES.TAG);
        if (tagFilterData.excluded.includes(tag.id)) {
            return 'EXCLUDED';
        }
        if (tagFilterData.selected.includes(tag.id)) {
            return 'SELECTED';
        }
    }

    return DEFAULT_FILTER_STATE;
}

async function loadTagsFromServer() {
    try {
        await loadTagDefinitionsFromServer();
    } finally {
        tagsLoadedOnce = true;
        onTagsChanged();
    }
}

async function loadTagDefinitionsFromServer() {
    if (!tagStoresBuilt) {
        rebuildTagStores();
        tagStoresBuilt = true;
        dropOldTagsCache();
    }
    try {
        const manifestResponse = await fetch('/api/tags/manifest', {
            method: 'POST',
            headers: getRequestHeaders(),
            body: JSON.stringify({}),
            cache: 'no-cache',
        });
        if (!manifestResponse.ok) {
            console.error(`Failed to read tag change cursors: ${manifestResponse.statusText}`);
            return;
        }
        const { changesSeq, assignmentChanges } = await manifestResponse.json();
        tagChangesSeq = typeof changesSeq === 'number' ? changesSeq : null;
        if (!entityTagChangesCursor && typeof assignmentChanges?.seq === 'number' && typeof assignmentChanges?.groupsVersion === 'number') {
            entityTagChangesCursor = { sinceSeq: assignmentChanges.seq, sinceGroupsVersion: assignmentChanges.groupsVersion };
        }
    } catch (error) {
        console.error('Error reading tag change cursors:', error);
    }
}

let tagStoresBuilt = false;

async function reindexTagAssignments() {
    try {
        invalidateCharactersFuseIndex();
        invalidateGroupsFuseIndex();

        printCharactersDebounced();
        printTagFilters();
    } catch (error) {
        console.error('Error reindexing tag assignments:', error);
        toastr.warning('Could not load tag data. Tags may be missing.', 'Tag Loading Error', { timeOut: 10000 });
    }
}

/**
 * @param {string[]} tagIds
 * @param {boolean} sort
 * @returns {Tag[]}
 */
function tagIdsToTagList(tagIds, sort) {
    const list = cachedTagsForIds(tagIds);
    if (sort) list.sort(compareTagsForSort);
    return list;
}

/**
 * Gets a list of all tags for a given entity key.
 * If you have an entity, you can get it's key easily via `getTagKeyForEntity(entity)`.
 *
 * @param {string} key - The key for which to get tags via the tag map
 * @param {boolean} [sort=true] - Whether the tag list should be sorted
 * @param {string[]} [residencyFallbackTagIds] - Tag ids to use when `key` isn't a `charactersStore`-resident
 * character. Only consulted on a residency miss; a resident character's own `tag_ids` always wins.
 * @returns {Tag[]} A list of tags
 */
function getTagsList(key, sort = true, residencyFallbackTagIds = undefined) {
    if (key === null || key === undefined) {
        return [];
    }

    const character = charactersStore.get(key);
    if (character) {
        const tagIds = Array.isArray(character.tag_ids) ? character.tag_ids : [];
        return tagIdsToTagList(tagIds, sort);
    }
    const group = groupsStore.get(key);
    if (group) {
        const tagIds = Array.isArray(group.tag_ids) ? group.tag_ids : [];
        return tagIdsToTagList(tagIds, sort);
    }

    if (Array.isArray(residencyFallbackTagIds)) {
        return tagIdsToTagList(residencyFallbackTagIds, sort);
    }

    return [];
}


/**
 * Gets the current tag key based on the currently selected character or group
 */
function getTagKey() {
    if (selected_group && menu_type === 'group_edit') {
        return selected_group;
    }

    if (getSelectionState().type === 'character' && menu_type === 'character_edit') {
        return getCurrentCharacter().avatar;
    }

    return null;
}

/**
 * Gets the tag key for any provided entity/id/key. If a valid tag key is provided, it just returns this.
 * Robust method to find a valid tag key for any entity.
 *
 * @param {object|number|string} entityOrKey An entity with id property (character, group, tag), or directly an id or tag key.
 * @returns {string|undefined} The tag key that can be found.
 */
function getTagKeyForEntity(entityOrKey) {
    let x = entityOrKey;

    // If it's an object and has an 'id' property, we take this for further processing
    if (typeof x === 'object' && x !== null && 'id' in x) {
        x = x.id;
    }

    // Next lets check if its a valid character or character id, so we can swith it to its tag
    let character;
    if (!character && characters.indexOf(x) >= 0) character = x; // Check for char object
    if (!character) character = charactersStore.get(x);

    if (character) {
        x = character.avatar;
    }

    if (x && resolveTagIdsArray(x)) {
        return x;
    }

    // If none of the above, we cannot find a valid tag key
    return undefined;
}

/**
 * Adds one or more tags to a given entity
 *
 * @param {Tag|Tag[]} tag - The tag or tags to add
 * @param {string|string[]} entityId - The entity or entities to add this tag to. Has to be the entity key (e.g. `addTagToEntity`).
 * @returns {boolean} Whether at least one tag was added
 */
export function addTagsToEntity(tag, entityId) {
    const tags = Array.isArray(tag) ? tag : [tag];
    const entityIds = Array.isArray(entityId) ? entityId : [entityId];

    let result = false;

    /** @type {Set<string>} */
    const affectedKeys = new Set();

    // Add tags to the map
    entityIds.forEach((id) => {
        const key = id !== null && id !== undefined ? getTagKeyForEntity(id) : getTagKey();
        if (!key) return;
        affectedKeys.add(key);
        tags.forEach((tag) => {
            if (assignTagToKey(key, tag.id)) result = true;
        });
    });

    redrawAfterTagChange(tags.map(t => t.id), affectedKeys);

    return result;
}

/**
 * @param {string[]} tagIds
 * @returns {boolean}
 */
function tagChangeAffectsCurrentView(tagIds) {
    // A tag missing from tagsStore might be a folder.
    if (tagIds.some(id => !tagsStore.has(id) || isBogusFolder(tagsStore.get(id)))) {
        return true;
    }

    return characterLists().some(({ filter }) => {
        if (filter.getFilterData(FILTER_TYPES.SEARCH)) return true;
        const tagFilter = filter.getFilterData(FILTER_TYPES.TAG);
        const relevantTagIds = [...(tagFilter?.selected ?? []), ...(tagFilter?.excluded ?? [])];
        return relevantTagIds.length > 0 && tagIds.some(id => relevantTagIds.includes(id));
    });
}

/**
 * @param {string[]} tagIds
 * @param {Set<string>} affectedKeys
 */
function redrawAfterTagChange(tagIds, affectedKeys) {
    if (tagChangeAffectsCurrentView(tagIds)) {
        printCharactersDebounced();
        return;
    }

    updateEntityRowTags(affectedKeys);
}

/**
 * @param {Iterable<string>} keys
 */
function updateEntityRowTags(keys) {
    if ([...keys].length) redrawUncachedRows();
}

/**
 * Plain read-only chip data, shared by result and group list snapshots.
 * @param {string[]} ids
 * @param {FilterHelper} filter marks chips whose tags it selects as mandatory
 */
export function inlineTagView(ids, filter) {
    return cachedTagsForIds(ids).filter(tag => !tag.is_hidden_on_character_card).sort(compareTagsForSort).map(tag => ({
        id: tag.id, name: tag.name, thing: tag.thing, className: tag.class ?? '', title: tag.title ?? '', icon: tag.icon ?? '',
        removable: false, inactive: false, actionable: false,
        mandatory: isBogusFolder(tag) || determineTagFilterState(filter, tag, false) !== DEFAULT_FILTER_STATE,
    }));
}

/**
 * @param {Set<string>} tagIds
 * @returns {string[]}
 */
function getRenderedKeysWithAnyTag(tagIds) {
    const keys = [];
    const uncachedRows = uncachedRowsOnScreen();
    [...renderedListRows(), ...document.querySelectorAll('.group_member[data-avatar]')].forEach(el => {
        const key = el.getAttribute('data-avatar') ?? el.getAttribute('data-grid');
        const ids = resolveTagIdsArray(key) ?? uncachedRows.get(key) ?? [];
        if (ids.some(id => tagIds.has(id))) {
            keys.push(key);
        }
    });
    return keys;
}

/**
 * @returns {string[]}
 */
function getAllRenderedEntityKeys() {
    return renderedListRows().map(el => el.getAttribute('data-avatar') ?? el.getAttribute('data-grid'));
}

/** @returns {Element[]} rendered rows of every character list */
function renderedListRows() {
    return characterLists().flatMap(list => [...list.rowsElement()?.querySelectorAll('[data-avatar], [data-grid]') ?? []]);
}

const FIND_TAG_RESULT_LIMIT = 50;

/**
 * @param {string} needle
 * @param {string[]} assignedIds
 * @returns {Promise<{ value: string, thing?: string }[]>}
 */
async function findTagSuggestions(needle, assignedIds) {
    const skipIds = new Set(assignedIds);
    const pageSize = Math.min(FIND_TAG_RESULT_LIMIT + skipIds.size, TAG_REQUEST_MAX_IDS);
    const [page, exact] = await Promise.all([
        searchTagsByName(needle, { pageSize }),
        needle.trim() ? findTagByName(needle) : null,
    ]);
    const rows = page?.rows ?? tags.filter(tag => includesIgnoreCaseAndAccents(tag.name, needle)).sort(compareTagsForSort);
    const item = tag => ({ value: tag.name, thing: tag.thing });
    const result = rows.filter(tag => !skipIds.has(tag.id)).map(tag => item(tagsStore.get(tag.id) ?? tag)).slice(0, FIND_TAG_RESULT_LIMIT);
    if (exact && !skipIds.has(exact.id) && !result.some(found => equalsIgnoreCaseAndAccents(found.value, exact.name))) result.unshift(item(exact));
    if (needle && !exact) result.unshift({ value: needle });
    return result;
}

/**
 * Merges tag definitions the server resolved on the client's behalf into the local `tagsStore`, for any id
 * this client doesn't already have a definition for - otherwise a server-minted tag would render invisible
 * until some unrelated future refetch pulled it in.
 * @param {object[]} tagDefinitions
 * @param {import('@st/protocol/name-styles').NameStyles} [nameStyles] name styles from the same response
 */
function mergeServerTagDefinitions(tagDefinitions, nameStyles) {
    if (nameStyles) addNameStyles(TAG_NAME_STYLES, nameStyles);
    if (!Array.isArray(tagDefinitions) || tagDefinitions.length === 0) return;

    let addedAny = false;
    for (const tag of tagDefinitions) {
        if (!tag || typeof tag.id !== 'string' || tagsStore.has(tag.id)) continue;
        addStoredTag(tag);
        addedAny = true;
    }
    if (addedAny) {
        tagsStore.reindex();
        invalidateTagsFuseIndex();
        invalidateCharactersFuseIndex();
    }
}

/**
 * Gives character `avatar` the tags of the folders open in `folders` (an imported card lands in the folder shown).
 * @param {string} avatar
 * @param {FilterHelper | undefined} folders
 */
export async function assignOpenFolderTags(avatar, folders) {
    const ids = (folders ? getOpenBogusFolders(folders) : []).map(tag => tag.id);
    if (ids.length === 0) return;
    if (resolveTagIdsArray(avatar)) {
        if (ids.map(id => assignTagToKey(avatar, id)).some(Boolean)) redrawAfterTagChange(ids, new Set([avatar]));
    } else {
        await saveTagsOnUncachedKey(avatar, ids, true);
    }
}

/**
 * Gets a tag from the tags array based on the provided tag name (insensitive soft matching)
 *
 * @param {string} tagName - The name of the tag to search for
 * @returns {Tag?} The tag object that matches the provided tag name, or undefined if no match is found
 */
function getTag(tagName) {
    return tags.find(t => equalsIgnoreCaseAndAccents(t.name, tagName));
}

const TAG_BY_NAMES_MAX = 100;

/**
 * @param {string[]} names
 * @returns {Promise<Map<string, Tag | null>>}
 */
async function findTagsByNames(names) {
    /** @type {Map<string, Tag | null>} */
    const found = new Map();
    const distinct = [...new Set(names)];
    for (let i = 0; i < distinct.length; i += TAG_BY_NAMES_MAX) {
        const slice = distinct.slice(i, i + TAG_BY_NAMES_MAX);
        let tagLookup = null;
        try {
            tagLookup = await fetchTags('/api/tags/by-names', { names: slice });
        } catch (error) {
            console.error('/api/tags/by-names failed:', error);
        }
        if (!Array.isArray(tagLookup?.tags)) {
            for (const name of slice) found.set(name, getTag(name) ?? null);
            continue;
        }
        mergeServerTagDefinitions(tagLookup.tags.map(entry => entry?.tag).filter(isTagObject));
        for (const { name, tag } of tagLookup.tags) {
            found.set(name, isTagObject(tag) ? (tagsStore.get(tag.id) ?? null) : null);
        }
    }
    return found;
}

/**
 * @param {string} name
 * @returns {Promise<Tag | null>}
 */
async function findTagByName(name) {
    return (await findTagsByNames([name])).get(name) ?? null;
}

/**
 * @param {string[]} ids
 * @returns {Promise<{ tags: Map<string, Tag>, gone: Set<string> } | null>}
 */
export async function readTagsForIds(ids) {
    /** @type {Map<string, Tag>} */
    const found = new Map();
    /** @type {Set<string>} */
    const gone = new Set();
    const missing = [];
    for (const id of new Set(ids)) {
        const cached = tagsStore.get(mergedTagTarget(id));
        if (cached) found.set(id, cached);
        else missing.push(id);
    }
    for (let i = 0; i < missing.length; i += TAG_REQUEST_MAX_IDS) {
        const tagLookup = await fetchTags('/api/tags/by-ids', { ids: missing.slice(i, i + TAG_REQUEST_MAX_IDS) }).catch((error) => {
            console.error('/api/tags/by-ids failed:', error);
            return null;
        });
        if (!tagLookup || !Array.isArray(tagLookup.tags) || !Array.isArray(tagLookup.deletedIds)) return null;
        mergeServerTagDefinitions(tagLookup.tags);
        for (const id of tagLookup.deletedIds) gone.add(String(id));
    }
    for (const id of missing) {
        const tag = tagsStore.get(mergedTagTarget(id));
        if (tag) found.set(id, tag);
    }
    return { tags: found, gone };
}

/** @type {Set<string>} */
const tagIdsWithoutDefinition = new Set();

/** @type {Set<string>} */
const missingTagIds = new Set();
let missingTagFetchQueued = false;
/** @type {Promise<void>} */
let missingTagFetches = Promise.resolve();

/**
 * @param {string[]} tagIds
 * @returns {Tag[]}
 */
function cachedTagsForIds(tagIds) {
    /** @type {Tag[]} */
    const found = [];
    for (const { id, displayedId } of displayedTagIds(tagIds)) {
        const tag = tagsStore.get(displayedId);
        if (tag) found.push(tag);
        else noteMissingTagDefinition(id);
    }
    return found;
}

/** @param {string} id */
function noteMissingTagDefinition(id) {
    if (typeof id !== 'string' || id === '' || tagIdsWithoutDefinition.has(id)) return;
    missingTagIds.add(id);
    if (missingTagFetchQueued) return;
    missingTagFetchQueued = true;
    queueMicrotask(() => {
        missingTagFetches = missingTagFetches.then(readMissingTagDefinitions)
            .catch(error => console.error('readMissingTagDefinitions failed:', error));
    });
}

async function readMissingTagDefinitions() {
    missingTagFetchQueued = false;
    const ids = [...missingTagIds].filter(id => !tagsStore.has(id));
    missingTagIds.clear();
    let readAny = false;
    for (let i = 0; i < ids.length; i += TAG_REQUEST_MAX_IDS) {
        const chunk = ids.slice(i, i + TAG_REQUEST_MAX_IDS);
        const tagLookup = await fetchTags('/api/tags/by-ids', { ids: chunk });
        if (!tagLookup || !Array.isArray(tagLookup.tags)) break;
        const returnedIds = new Set(tagLookup.tags.filter(isTagObject).map(tag => tag.id));
        for (const id of chunk) {
            if (!returnedIds.has(mergedTagTarget(id))) tagIdsWithoutDefinition.add(id);
        }
        if (returnedIds.size) {
            mergeServerTagDefinitions(tagLookup.tags);
            readAny = true;
        }
    }
    if (readAny) redrawTagsOnScreen();
}

function redrawTagsOnScreen() {
    const keys = new Set(getAllRenderedEntityKeys());
    document.querySelectorAll('.group_member[data-avatar]').forEach(el => keys.add(el.getAttribute('data-avatar')));
    const uncachedRows = uncachedRowsOnScreen();
    updateEntityRowTags([...keys].filter(key => !uncachedRows.has(key)));
    redrawUncachedRows();
    if (getTagKey() !== null) {
        if (selected_group) applyTagsOnGroupSelect(); else applyTagsOnCharacterSelect();
    }
    applyCharacterTagsToMessageDivs();
}

/** @returns {'manual'|'alphabetical'|'by_entries'} */
export function tagQuerySortField() {
    const mode = power_user.tag_sort_mode;
    return Object.values(tag_sort_mode).includes(mode) ? mode : tag_sort_mode.MANUAL;
}

/**
 * @param {string} term
 * @param {object} [options]
 * @param {number} [options.pageSize]
 * @param {string | null} [options.cursor]
 * @param {boolean} [options.used]
 * @param {'OPEN'|'CLOSED'} [options.folderType]
 * @returns {Promise<{ rows: Tag[], cursor: string | null } | null>}
 */
export async function searchTagsByName(term, { pageSize = FIND_TAG_RESULT_LIMIT, cursor = null, used = false, folderType = undefined } = {}) {
    const contains = String(term ?? '').trim();
    const filter = contains ? { contains } : {};
    if (used) filter.used = true;
    if (folderType) filter.folderType = folderType;
    const tagPage = await postTagQuery({
        filter,
        sort: { field: tagQuerySortField() },
        pageSize,
        cursor,
    });
    if (!tagPage || tagPage === 'invalid-cursor' || !Array.isArray(tagPage.rows)) return null;
    return { rows: tagPage.rows.filter(isTagObject), cursor: tagPage.cursor ?? null };
}

/**
 * In-flight tag creations by name, so a concurrent request for the same name awaits the first instead of creating a
 * duplicate.
 * @type {{ name: string, created: Promise<Tag | null> }[]}
 */
const tagNamesBeingCreated = [];

/**
 * Returns the tag for each name, creating missing ones. A new tag enters `tags` only after the server stores it.
 * Names that fail to create are omitted and reported in a single toast.
 *
 * @param {string[]} tagNames
 * @returns {Promise<Tag[]>} one tag per resolved name, in input order
 */
async function createNewTags(tagNames) {
    let storedAny = false;
    /** @type {string[]} */
    const failedNames = [];
    const found = await findTagsByNames(tagNames);

    const results = await Promise.all(tagNames.map(async (tagName) => {
        const existing = found.get(tagName) ?? getTag(tagName);
        if (existing) return existing;

        const inFlight = tagNamesBeingCreated.find(x => equalsIgnoreCaseAndAccents(x.name, tagName));
        if (inFlight) return inFlight.created;

        const entry = { name: tagName, created: /** @type {Promise<Tag | null>} */ (null) };
        entry.created = (async () => {
            const tag = newTagWithoutOrder(tagName);
            const outcome = await createTagOnServer(tag);
            if (outcome === 'failed') failedNames.push(tagName);
            if (outcome !== 'stored') return null;
            storedAny = true;
            console.debug('Created new tag', tag.name, 'with id', tag.id);
            return tag;
        })().finally(() => removeFromArray(tagNamesBeingCreated, entry));
        tagNamesBeingCreated.push(entry);
        return entry.created;
    }));

    if (failedNames.length) {
        toastr.error(
            `${failedNames.map(name => escapeHtml(name)).join('<br />')}<br />${t`Check the server connection and try again.`}`,
            t`Tags could not be created`,
            { escapeHtml: false },
        );
    }
    if (storedAny) await eventSource.emit(event_types.SETTINGS_UPDATED);

    return results.filter(Boolean);
}

/**
 * A new tag with default properties and no `sort_order`; the server assigns one on create.
 * @param {string} tagName
 * @returns {Tag}
 */
function newTagWithoutOrder(tagName) {
    return {
        id: uuidv4(),
        name: tagName,
        folder_type: TAG_FOLDER_DEFAULT_TYPE,
        filter_state: DEFAULT_FILTER_STATE,
        is_hidden_on_character_card: false,
        create_date: Date.now(),
    };
}

/**
 * Loads a list's saved `tag_filters` into `filterHelper`.
 * @param {FilterHelper} filterHelper - The filter helper instance
 */
function loadFilterStatesForContext(filterHelper) {
    const store = tagFiltersStore(filterHelper);
    if (!store) return;
    const saved = savedTagFilters(store);
    if (saved.favorites) filterHelper.setFilterData(FILTER_TYPES.FAV, saved.favorites, true);
    if (saved.groups) filterHelper.setFilterData(FILTER_TYPES.GROUP, saved.groups, true);

    const tagFilterData = filterHelper.getFilterData(FILTER_TYPES.TAG);
    for (const id of saved.selected) if (!tagFilterData.selected.includes(id)) tagFilterData.selected.push(id);
    for (const id of saved.excluded) if (!tagFilterData.excluded.includes(id)) tagFilterData.excluded.push(id);
    filterHelper.setFilterData(FILTER_TYPES.TAG, tagFilterData, true);
}

const USED_TAG_BAR_FIRST = 50;
const USED_TAG_BAR_MORE = 100;
const USED_TAG_BAR_RETRY_MS = 10000;

/**
 * @typedef {object} UsedTagChunk
 * @property {string | null} from
 * @property {number} size
 * @property {string[]} ids
 * @property {string | null} cursor
 * @property {string} hash
 */

const usedTagBar = {
    /** @type {string | null} */
    sort: null,
    /** @type {UsedTagChunk[]} */
    chunks: [],
    stale: true,
    moreRequested: false,
    queued: false,
    failedAt: 0,
    /** @type {Promise<void>} */
    chain: Promise.resolve(),
};

/** @returns {Tag[]} */
function usedTagsRead() {
    const seen = new Set();
    const list = [];
    for (const chunk of usedTagBar.chunks) {
        for (const id of chunk.ids) {
            const tag = seen.has(id) ? null : tagsStore.get(id);
            if (!tag) continue;
            seen.add(id);
            list.push(tag);
        }
    }
    return list;
}

/** @returns {boolean} */
function isUsedTagBarOnScreen() {
    return characterLists().some(list => {
        const bar = list.tagFiltersElement();
        return list.tagBarShown() && bar !== null && $(bar).is(':visible');
    });
}

function printAllTagFilters() {
    printTagFilters();
}

/**
 * @returns {Promise<boolean>}
 */
async function readUsedTags() {
    const sort = power_user.tag_sort_mode;
    let old = usedTagBar.sort === sort ? usedTagBar.chunks : [];
    const sizes = old.length ? old.map(chunk => chunk.size) : [USED_TAG_BAR_FIRST];
    if (usedTagBar.moreRequested && old.length) sizes.push(USED_TAG_BAR_MORE);
    const hadFailed = usedTagBar.failedAt !== 0;
    usedTagBar.stale = false;
    usedTagBar.moreRequested = false;

    let changed = usedTagBar.sort !== sort;
    let restarted = false;
    /** @type {UsedTagChunk[]} */
    const chunks = [];
    /** @type {string | null} */
    let cursor = null;
    for (let i = 0; i < sizes.length; i++) {
        const before = old[i]?.from === cursor && old[i].size === sizes[i] ? old[i] : null;
        const tagPage = await postTagQuery({
            filter: { used: true },
            sort: { field: sort },
            pageSize: sizes[i],
            cursor,
            ifHash: before?.hash ?? '',
        });
        if (tagPage === 'invalid-cursor' && !restarted) {
            restarted = true;
            old = [];
            chunks.length = 0;
            cursor = null;
            i = -1;
            continue;
        }
        if (!tagPage || tagPage === 'invalid-cursor' || typeof tagPage.hash !== 'string') {
            usedTagBar.stale = true;
            usedTagBar.failedAt = Date.now();
            return !hadFailed;
        }
        if (tagPage.unchanged && before) {
            chunks.push(before);
        } else {
            const rows = (tagPage.rows ?? []).filter(isTagObject);
            mergeServerTagDefinitions(rows.filter(row => !tagIdsBeingCreated.has(row.id)));
            chunks.push({ from: cursor, size: sizes[i], ids: rows.map(row => row.id), cursor: tagPage.cursor ?? null, hash: tagPage.hash });
            changed = true;
        }
        cursor = chunks[chunks.length - 1].cursor;
        if (cursor === null) break;
    }

    if (chunks.length !== usedTagBar.chunks.length) changed = true;
    usedTagBar.sort = sort;
    usedTagBar.chunks = chunks;
    usedTagBar.failedAt = 0;
    return changed || hadFailed;
}

function readUsedTagsIfNeeded() {
    if (usedTagBar.queued) return;
    if (!usedTagBar.stale && !usedTagBar.moreRequested && usedTagBar.sort === power_user.tag_sort_mode) return;
    if (usedTagBar.failedAt && Date.now() - usedTagBar.failedAt < USED_TAG_BAR_RETRY_MS) return;
    if (!isUsedTagBarOnScreen()) return;

    usedTagBar.queued = true;
    usedTagBar.chain = usedTagBar.chain.then(async () => {
        usedTagBar.queued = false;
        if (await readUsedTags()) printAllTagFilters();
    }).catch(error => console.error('readUsedTags failed:', error));
}

const readUsedTagsSoon = debounce(() => readUsedTagsIfNeeded(), debounce_timeout.standard);

function refreshUsedTagBars() {
    usedTagBar.stale = true;
    usedTagBar.failedAt = 0;
    readUsedTagsSoon();
}

/** @type {IntersectionObserver | null} triggers readUsedTagsIfNeeded when a tag bar becomes visible */
let tagBarsSeen = null;

/**
 * Reads used tags when `bar` becomes visible.
 * @param {Element} bar
 * @returns {() => void} stops observing
 */
export function watchTagFilterBar(bar) {
    const seen = tagBarsSeen ??= new IntersectionObserver((entries) => {
        if (entries.some(entry => entry.isIntersecting)) readUsedTagsIfNeeded();
    });
    seen.observe(bar);
    return () => seen.unobserve(bar);
}


const savedFilterTagFetch = {
    /** @type {Set<string>} */
    unreadable: new Set(),
    reading: false,
    failedAt: 0,
};

function readSavedFilterTagsIfNeeded() {
    const tagFetch = savedFilterTagFetch;
    if (tagFetch.reading) return;
    if (tagFetch.failedAt && Date.now() - tagFetch.failedAt < USED_TAG_BAR_RETRY_MS) return;

    /** @type {Set<string>} */
    const ids = new Set();
    for (const helper of tagFilterHelpers()) {
        const data = helper.getFilterData(FILTER_TYPES.TAG);
        for (const id of [...(data?.selected ?? []), ...(data?.excluded ?? [])]) {
            if (!tagsStore.has(id) && !tagFetch.unreadable.has(id) && !tagIdsBeingCreated.has(id)) ids.add(id);
        }
    }
    if (!ids.size) return;

    tagFetch.reading = true;
    readSavedFilterTags([...ids])
        .catch(error => {
            console.error('readSavedFilterTags failed:', error);
            tagFetch.failedAt = Date.now();
        })
        .finally(() => {
            tagFetch.reading = false;
            // A list created during the read (e.g. a Characters tab) may filter on tags not read yet.
            readSavedFilterTagsIfNeeded();
        });
}

/** @param {string[]} ids */
async function readSavedFilterTags(ids) {
    const tagFetch = savedFilterTagFetch;
    /** @type {string[]} */
    const gone = [];
    let failed = false;
    for (let i = 0; i < ids.length && !failed; i += TAG_REQUEST_MAX_IDS) {
        const slice = ids.slice(i, i + TAG_REQUEST_MAX_IDS);
        const tagLookup = await fetchTags('/api/tags/by-ids', { ids: slice });
        if (!tagLookup || !Array.isArray(tagLookup.tags) || !Array.isArray(tagLookup.deletedIds)) {
            failed = true;
            break;
        }
        mergeServerTagDefinitions(tagLookup.tags);
        const drops = new Map(deletedAndMergedTags(tagLookup).map(drop => [drop.id, drop.replaceWithId]));
        for (const id of slice) {
            if (!drops.has(id)) {
                if (!tagsStore.has(id)) tagFetch.unreadable.add(id);
            } else if (drops.get(id) === undefined) {
                gone.push(id);
            } else {
                moveTagFilters(id, /** @type {string} */ (drops.get(id)));
            }
        }
    }
    tagFetch.failedAt = failed ? Date.now() : 0;
    removeDeletedTagFilters(gone);
    printAllTagFilters();
}

/**
 * @param {string[]} deletedIds
 */
function removeDeletedTagFilters(deletedIds) {
    if (!deletedIds.length) return;
    const gone = new Set(deletedIds);
    const bars = /** @type {[FilterHelper, string][]} */ (
        characterLists().map(list => [list.filter, list.label ?? t`the character list`]));
    /** @type {string[]} */
    const lines = [];
    for (const [helper, barName] of bars) {
        const data = helper.getFilterData(FILTER_TYPES.TAG);
        const store = tagFiltersStore(helper);
        let removedAny = false;
        /** @param {string[]} list */
        const kept = (list) => (Array.isArray(list) ? list : []).filter(id => {
            if (!gone.has(id)) return true;
            removedAny = true;
            lines.push(t`a removed tag, which filtered ${barName}`);
            if (store) saveTagFilterState(store, id, 'UNDEFINED');
            return false;
        });
        const next = { selected: kept(data?.selected), excluded: kept(data?.excluded) };
        if (removedAny) helper.setFilterData(FILTER_TYPES.TAG, next);
    }
    if (!lines.length) return;
    toastr.warning(
        `${t`These tags no longer exist, so the filters on them were removed:`}<br />${lines.join('<br />')}`,
        t`Tag filters removed`,
        { escapeHtml: false, timeOut: 0, extendedTimeOut: 0 },
    );
}

/**
 * Placeholder for a saved filter's tag that isn't loaded yet.
 * @param {string} id
 * @returns {Tag}
 */
function savedFilterStandIn(id) {
    return { id, name: id, folder_type: TAG_FOLDER_DEFAULT_TYPE };
}

/**
 * @param {Tag[]} shown
 * @param {FilterHelper} filterHelper
 * @returns {Tag[]}
 */
function withSavedFilterTags(listedTags, filterHelper) {
    const data = filterHelper.getFilterData(FILTER_TYPES.TAG);
    const visibleIds = new Set(listedTags.map(tag => tag.id));
    /** @type {Tag[]} */
    const extra = [];
    for (const ids of [data?.selected, data?.excluded]) {
        for (const id of Array.isArray(ids) ? ids : []) {
            const tag = tagsStore.get(id) ?? savedFilterStandIn(id);
            if (visibleIds.has(id)) continue;
            visibleIds.add(id);
            extra.push(tag);
        }
    }
    return extra.length ? [...listedTags, ...extra.sort(compareTagsForSort)] : listedTags;
}

/**
 * Redraws the tag bar of every character list, including the group editor's.
 * @param {number} [_type] unused; kept for callers passing a tag_filter_type
 */
function printTagFilters(_type = tag_filter_type.character) {
    for (const list of characterLists()) printListTagFilters(list);
}

/**
 * Redraws `list`'s tag bar.
 * @param {import('./character-list.js').CharacterList} list
 */
export function printListTagFilters(list) {
    readUsedTagsIfNeeded();
    readSavedFilterTagsIfNeeded();
    const ui = list.ui();
    if (!ui) return;
    showTagBar(ui.controls, list.filter, {
        actions: Object.values(ACTIONABLE_TAGS).filter(tag => list.groups || tag !== ACTIONABLE_TAGS.GROUP),
        visible: list.tagBarShown(), expanded: list.tagBar.expanded, folders: getOpenBogusFolders(list.filter),
    });
}

/**
 * @param {{ showTags(bar: object): void }} controls
 * @param {FilterHelper} filterHelper
 * @param {{ actions: object[], visible: boolean, expanded: boolean, folders: Tag[] }} bar
 */
function showTagBar(controls, filterHelper, { actions, visible, expanded, folders }) {
    const used = usedTagsRead();
    const moreToRead = usedTagBar.chunks.length > 0 && usedTagBar.chunks[usedTagBar.chunks.length - 1].cursor !== null;
    const tagsToDisplay = withSavedFilterTags(expanded ? used : used.slice(0, USED_TAG_BAR_FIRST), filterHelper);
    /** @type {'more' | 'failed' | null} */
    const tail = usedTagBar.failedAt || savedFilterTagFetch.failedAt ? 'failed'
        : (moreToRead || (!expanded && used.length > USED_TAG_BAR_FIRST)) ? 'more' : null;
    const actionTags = [...actions, ...Object.values(InListActionable)];
    const filtering = [ACTIONABLE_TAGS.FAV, ACTIONABLE_TAGS.GROUP];
    controls.showTags({
        tags: [...actionTags, ...tagsToDisplay].map(tag => ({ id: String(tag.id), name: String(tag.name), thing: tag.thing,
            icon: tag.icon ?? '', className: tag.class ?? '', title: tag.title ?? '', action: actionTags.includes(tag),
            state: tag === ACTIONABLE_TAGS.HINT ? visible ? 'SELECTED' : 'UNDEFINED'
                : actionTags.includes(tag) && !filtering.includes(tag) ? 'UNDEFINED' : determineTagFilterState(filterHelper, tag, actionTags.includes(tag)),
        })),
        folders: folders.sort(compareTagsForSort).map(tag => ({
            id: tag.id, name: tag.name, thing: tag.thing, className: tag.class ?? '', title: tag.title ?? '', icon: tag.icon ?? '',
            removable: true, inactive: false, actionable: false,
        })),
        visible, tail, expanded,
    });
}

/**
 * @param {string} state
 * @returns {string} the state after a click: UNDEFINED -> SELECTED -> EXCLUDED -> UNDEFINED
 */
function nextFilterState(state) {
    const keys = ['UNDEFINED', 'SELECTED', 'EXCLUDED'];
    const key = keys.find(key => isFilterState(state, FILTER_STATES[key])) ?? 'UNDEFINED';
    return keys[(keys.indexOf(key) + 1) % keys.length];
}

/**
 * Click handlers for `list`'s tag bar chips.
 * @param {import('./character-list.js').CharacterList} list
 */
export function characterTagFilterUi(list) {
    const helper = list.filter;
    const store = () => /** @type {TagFiltersStore} */ (tagFiltersStore(helper));
    return {
        removeFolder(id) { chooseTagFilterFolder(list, id, true); },
        clearFolders() { clearTagFilterFolders(list); },
        async activate(id) {
            if (id === ACTIONABLE_TAGS.VIEW.id) {
                await onViewTagsListClick();
            } else if (id === ACTIONABLE_TAGS.HINT.id) {
                list.setTagBarShown(!list.tagBarShown());
                readUsedTagsIfNeeded();
            } else if (id === ACTIONABLE_TAGS.UNFILTER.id) {
                saveTagFilters(store(), { selected: [], excluded: [] });
                const tagMode = list.getView().tags.mode;
                list.setView({ text: '', conditions: [], tags: { include: [], exclude: [], mode: tagMode }, fav: undefined, group: undefined });
            } else if (id === ACTIONABLE_TAGS.FAV.id || id === ACTIONABLE_TAGS.GROUP.id) {
                const [type, field] = id === ACTIONABLE_TAGS.FAV.id ? [FILTER_TYPES.FAV, ACTIONABLE_FILTER_FIELDS.FAV] : [FILTER_TYPES.GROUP, ACTIONABLE_FILTER_FIELDS.GROUP];
                const state = nextFilterState(helper.getFilterData(type));
                saveActionableFilterState(store(), field, state);
                list.setFilterFromUser(type, state);
            } else {
                const data = helper.getFilterData(FILTER_TYPES.TAG);
                const state = nextFilterState(determineTagFilterState(helper, { id }, false));
                const selected = (data?.selected ?? []).filter(tagId => tagId !== id);
                const excluded = (data?.excluded ?? []).filter(tagId => tagId !== id);
                if (state === 'SELECTED') selected.push(id);
                if (state === 'EXCLUDED') excluded.push(id);
                saveTagFilterState(store(), id, state);
                list.setFilterFromUser(FILTER_TYPES.TAG, { selected, excluded });
            }
            printListTagFilters(list);
        },
        more(_element, retry) {
            if (retry) {
                usedTagBar.failedAt = savedFilterTagFetch.failedAt = 0;
                usedTagBar.stale = true;
                readUsedTagsIfNeeded();
                readSavedFilterTagsIfNeeded();
            } else {
                const wasExpanded = list.tagBar.expanded;
                list.tagBar.expanded = true;
                if (wasExpanded || usedTagsRead().length <= USED_TAG_BAR_FIRST) {
                    usedTagBar.moreRequested = true;
                    readUsedTagsIfNeeded();
                }
            }
            printListTagFilters(list);
        },
    };
}

/**
 * Switched uses (`/api/tags/uses`) of the characters whose tags are drawn with their uses, by avatar: whether each is
 * public where that isn't its tag's default. Dropped when the character's tags are reread.
 * @type {Map<string, Record<string, boolean>>}
 */
const tagUseOverrides = new Map();
/** @type {Map<string, Promise<void>>} */
const tagUseReads = new Map();
/** Bumped when read uses go stale, so a read sent before doesn't store what it got. */
let tagUseEpoch = 0;

/**
 * Forgets the switched uses read for characters `ids`, every character when null.
 * @param {string[] | null} ids
 */
function forgetTagUses(ids) {
    tagUseEpoch++;
    tagUseReads.clear();
    if (ids === null) tagUseOverrides.clear();
    else for (const id of ids) tagUseOverrides.delete(id);
}

/**
 * Reads character `avatar`'s switched uses unless they are known, then calls `publish`.
 * @param {string} avatar
 * @param {() => void} publish
 */
function readTagUses(avatar, publish) {
    if (tagUseOverrides.has(avatar) || !isCharacterFilename(avatar)) return;
    let reading = tagUseReads.get(avatar);
    if (!reading) {
        const epoch = tagUseEpoch;
        reading = fetch('/api/tags/uses', {
            method: 'POST', headers: getRequestHeaders(), body: JSON.stringify({ ids: [avatar] }), cache: 'no-cache',
        }).then(response => (response.ok ? response.json() : null)).then((uses) => {
            if (epoch === tagUseEpoch && uses && typeof uses[avatar] === 'object') tagUseOverrides.set(avatar, uses[avatar]);
        }).catch(error => console.error('Could not read tag uses', error)).finally(() => {
            if (tagUseReads.get(avatar) === reading) tagUseReads.delete(avatar);
        });
        tagUseReads.set(avatar, reading);
    }
    void reading.then(() => { if (tagUseOverrides.has(avatar)) publish(); });
}

/**
 * How character `avatar` uses `tag`, once its switched uses are read.
 * @param {string} avatar
 * @param {Tag} tag
 * @returns {{ public: boolean, switched: boolean } | undefined}
 */
function tagUseOf(avatar, tag) {
    const overrides = tagUseOverrides.get(avatar);
    if (!overrides) return undefined;
    const switched = Object.hasOwn(overrides, tag.id);
    return { public: switched ? overrides[tag.id] : tag.personal !== true, switched };
}

/**
 * Makes character `avatar`'s use of tag `tagId` public or personal, shown at once and put back if the server refuses.
 * @param {string} avatar
 * @param {string} tagId
 * @param {boolean} isPublic
 */
async function setTagUse(avatar, tagId, isPublic) {
    const before = tagUseOverrides.get(avatar);
    const tag = tagsStore.get(tagId);
    if (!before || !tag) return;
    const next = { ...before };
    if (isPublic === (tag.personal !== true)) delete next[tagId];
    else next[tagId] = isPublic;
    tagUseOverrides.set(avatar, next);
    publishCharacterTags();
    const response = await fetch('/api/tags/use', {
        method: 'POST', headers: getRequestHeaders(), body: JSON.stringify({ id: avatar, tagId, public: isPublic }), cache: 'no-cache',
    }).catch(() => null);
    if (response?.ok) return;
    if (tagUseOverrides.get(avatar) === next) tagUseOverrides.set(avatar, before);
    publishCharacterTags();
    throw text`Not saved. Check the server connection and try again.`;
}

/**
 * Whether `value` is a `{ [tag id]: boolean }` map of switched uses.
 * @param {unknown} value
 * @returns {value is Record<string, boolean>}
 */
function isSwitchMap(value) {
    return !!value && typeof value === 'object' && !Array.isArray(value) && Object.values(value).every(v => typeof v === 'boolean');
}

/**
 * A draft's use of `tag`, from its switched uses `switches`.
 * @param {Record<string, boolean>} switches
 * @param {Tag} tag
 */
function draftUseOf(switches, tag) {
    const switched = Object.hasOwn(switches, tag.id);
    return { public: switched ? switches[tag.id] : tag.personal !== true, switched };
}

/**
 * `switches` with `tagId` made public or personal: kept only where that isn't the tag's default.
 * @param {Record<string, boolean>} switches
 * @param {string} tagId
 * @param {boolean} isPublic
 */
function switchedTo(switches, tagId, isPublic) {
    const next = { ...switches };
    if (isPublic === (tagsStore.get(tagId)?.personal !== true)) delete next[tagId];
    else next[tagId] = isPublic;
    return next;
}

/**
 * A draft's switches after tags `drops` went: a merged-away tag's switch moves to its target unless the draft has one
 * for the target, as the server does for stored characters.
 * @param {Record<string, boolean>} switches
 * @param {{ id: string, replaceWithId?: string }[]} drops
 */
function switchesAfterDrops(switches, drops) {
    const next = { ...switches };
    for (const { id, replaceWithId } of drops) {
        if (!Object.hasOwn(next, id)) continue;
        const value = next[id];
        delete next[id];
        if (replaceWithId && !Object.hasOwn(next, replaceWithId)) next[replaceWithId] = value;
    }
    return next;
}

/**
 * A tag as a character's tag list shows it.
 * @param {Tag} tag
 * @param {string | Record<string, boolean>} owner the character whose use it is, or a draft's switched uses
 */
function assignedTagView(tag, owner) {
    return {
        id: tag.id, name: tag.name, thing: tag.thing, className: tag.class ?? '', title: tag.title ?? '', icon: tag.icon ?? '',
        removable: true, inactive: false, actionable: false,
        use: typeof owner === 'string' ? tagUseOf(owner, tag) : draftUseOf(owner, tag),
    };
}

/**
 * Forgets the switched uses read for characters `ids` (every character when null), so the lists showing them read
 * them again: another tab or a restore changed them.
 * @param {string[] | null} ids
 */
export function onTagUsesChanged(ids) {
    forgetTagUses(ids);
    publishCharacterTags();
}

let characterTagKey = null;
let characterTagDraft = [];
/** @type {Record<string, boolean>} the drawer's new character's switched uses, by tag id */
let characterTagDraftUses = {};
let characterTagEpoch = 0;
let characterTagsExpanded = false;
/** @type {Set<() => void>} redraw callbacks of `characterTagsOf` lists, called when the character panel's list redraws */
const characterTagLists = new Set();

export function selectCharacterTags(id, reset = false) {
    if (id !== characterTagKey || reset) {
        characterTagKey = id;
        characterTagDraft = [];
        characterTagDraftUses = {};
        characterTagsExpanded = false;
        characterTagEpoch++;
    }
    publishCharacterTags();
}

export function characterTagIds() {
    return (characterTagKey ? resolveTagIdsArray(characterTagKey) ?? [] : characterTagDraft).slice();
}

/** The drawer's new character's switched uses of its tags, by tag id: `tag_uses` of /api/characters/create. */
export function characterTagDraftSwitches() {
    return Object.fromEntries(Object.entries(characterTagDraftUses).filter(([id]) => characterTagDraft.includes(id)));
}

function publishCharacterTags() {
    for (const publish of characterTagLists) publish();
    if (!newUiStarted()) return;
    const all = cachedTagsForIds(characterTagIds()).sort(compareTagsForSort);
    const visible = characterTagsExpanded ? all : all.slice(0, 50);
    const key = characterTagKey;
    if (key) readTagUses(key, publishCharacterTags);
    newUi().characterTags.show({
        tags: visible.map(tag => assignedTagView(tag, key ?? characterTagDraftUses)), skipped: all.length - visible.length, expandable: true,
    }, characterTagEpoch);
}

export function characterTagsUi() {
    return {
        inputHost: document.getElementById('character-tag-input'),
        input: {
            search: term => findTagSuggestions(term, characterTagIds()),
            async choose(name) {
                const epoch = characterTagEpoch, key = characterTagKey;
                const [tag] = await createNewTags([name]);
                if (!tag || epoch !== characterTagEpoch) return;
                if (key) {
                    if (assignTagToKey(key, tag.id)) redrawAfterTagChange([tag.id], new Set([key]));
                    applyCharacterTagsToMessageDivs();
                } else if (!characterTagDraft.includes(tag.id)) characterTagDraft.push(tag.id);
                publishCharacterTags();
            },
            manage: () => onViewTagsListClick(),
        },
        tags: {
            remove(id) {
                if (characterTagKey) {
                    if (unassignTagFromKey(characterTagKey, id)) redrawAfterTagChange([id], new Set([characterTagKey]));
                    applyCharacterTagsToMessageDivs();
                } else {
                    characterTagDraft = characterTagDraft.filter(each => each !== id);
                    delete characterTagDraftUses[id];
                }
                publishCharacterTags();
            },
            async use(id, isPublic) {
                if (characterTagKey) return setTagUse(characterTagKey, id, isPublic);
                characterTagDraftUses = switchedTo(characterTagDraftUses, id, isPublic);
                publishCharacterTags();
            },
            expand() { characterTagsExpanded = true; publishCharacterTags(); },
            activate() {},
        },
    };
}

/**
 * Tag list for character `avatar`, rendered outside the panel (the character editor page). Calls `show` now and after
 * each change, until `stop`.
 * @param {string} avatar
 * @param {(view: { tags: object[], skipped: number, expandable: boolean }) => void} show
 */
export function characterTagsOf(avatar, show) {
    let expanded = false;
    const ids = () => (resolveTagIdsArray(avatar) ?? []).slice();
    const publish = () => {
        readTagUses(avatar, publish);
        showTagList(ids(), expanded, show, avatar);
    };
    characterTagLists.add(publish);
    publish();
    return {
        input: {
            search: term => findTagSuggestions(term, ids()),
            async choose(name) {
                const [tag] = await createNewTags([name]);
                if (!tag) return;
                if (assignTagToKey(avatar, tag.id)) redrawAfterTagChange([tag.id], new Set([avatar]));
                applyCharacterTagsToMessageDivs();
                publishCharacterTags();
            },
            manage: () => onViewTagsListClick(),
        },
        tags: {
            remove(id) {
                if (unassignTagFromKey(avatar, id)) redrawAfterTagChange([id], new Set([avatar]));
                applyCharacterTagsToMessageDivs();
                publishCharacterTags();
            },
            use: (id, isPublic) => setTagUse(avatar, id, isPublic),
            expand() { expanded = true; publish(); },
            activate() {},
        },
        stop: () => { characterTagLists.delete(publish); },
    };
}

/**
 * Calls `show` with tags `ids` (first 50 unless `expanded`), shaped like `characterTagsOf`'s view.
 * @param {string[]} ids
 * @param {boolean} expanded
 * @param {(view: { tags: object[], skipped: number, expandable: boolean }) => void} show
 * @param {string | Record<string, boolean>} owner whose uses they are: a character, or a draft's switched uses
 */
function showTagList(ids, expanded, show, owner) {
    const all = cachedTagsForIds(ids).sort(compareTagsForSort);
    const visible = expanded ? all : all.slice(0, 50);
    show({ tags: visible.map(tag => assignedTagView(tag, owner)), skipped: all.length - visible.length, expandable: true });
}

/**
 * `characterTagsOf` for a character not yet created: ids come from `read`, adds and removals go to `write`, its
 * switched uses (by tag id) from `readUses` and to `writeUses`, and `refresh` re-renders after either read changes.
 * @param {() => string[]} read
 * @param {(ids: string[]) => void} write
 * @param {(view: { tags: object[], skipped: number, expandable: boolean }) => void} show
 * @param {() => Record<string, boolean>} readUses
 * @param {(uses: Record<string, boolean>) => void} writeUses
 */
export function newCharacterTagsOf(read, write, show, readUses, writeUses) {
    let expanded = false;
    const publish = () => showTagList(read(), expanded, show, readUses());
    characterTagLists.add(publish);
    publish();
    return {
        input: {
            search: term => findTagSuggestions(term, read()),
            async choose(name) {
                const [tag] = await createNewTags([name]);
                if (tag && !read().includes(tag.id)) write([...read(), tag.id]);
            },
            manage: () => onViewTagsListClick(),
        },
        tags: {
            remove(id) {
                write(read().filter(each => each !== id));
                if (!Object.hasOwn(readUses(), id)) return;
                const uses = { ...readUses() };
                delete uses[id];
                writeUses(uses);
            },
            async use(id, isPublic) { writeUses(switchedTo(readUses(), id, isPublic)); },
            expand() { expanded = true; publish(); },
            activate() {},
        },
        refresh: publish,
        stop: () => { characterTagLists.delete(publish); },
    };
}

export function applyTagsOnCharacterSelect() {
    publishCharacterTags();
}

let groupTagKey = null;
let groupTagDraft = [];
let groupTagEpoch = 0;
let groupTagsExpanded = false;

export function selectGroupTags(id) {
    groupTagKey = id;
    groupTagDraft = [];
    groupTagsExpanded = false;
    groupTagEpoch++;
    publishGroupTags();
}

export function groupDraftTagIds() {
    return groupTagDraft.slice();
}

export function saveGroupDraftTags(id, ids) {
    setKeyTagIds(id, ids);
}

function groupTagIds() {
    return groupTagKey ? (resolveTagIdsArray(groupTagKey) ?? []) : groupTagDraft;
}

function publishGroupTags() {
    if (!newUiStarted()) return;
    const all = cachedTagsForIds(groupTagIds()).sort(compareTagsForSort);
    const visible = groupTagsExpanded ? all : all.slice(0, 50);
    newUi().groupLists.tags.show({
        tags: visible.map(tag => ({ id: tag.id, name: tag.name, thing: tag.thing,
            className: tag.class ?? '', title: tag.title ?? '', icon: tag.icon ?? '',
            removable: true, inactive: false, actionable: false,
        })),
        skipped: all.length - visible.length,
        expandable: true,
    });
}

export function groupEditorTagsUi() {
    return {
        input: {
            search: term => findTagSuggestions(term, groupTagIds()),
            async choose(name) {
                const epoch = groupTagEpoch, key = groupTagKey;
                const [tag] = await createNewTags([name]);
                if (!tag || epoch !== groupTagEpoch) return;
                if (key) {
                    if (assignTagToKey(key, tag.id)) redrawAfterTagChange([tag.id], new Set([key]));
                } else if (!groupTagDraft.includes(tag.id)) groupTagDraft.push(tag.id);
                publishGroupTags();
            },
            manage: () => onViewTagsListClick(),
        },
        tags: {
            remove(id) {
                if (groupTagKey) {
                    if (unassignTagFromKey(groupTagKey, id)) redrawAfterTagChange([id], new Set([groupTagKey]));
                } else groupTagDraft = groupTagDraft.filter(each => each !== id);
                publishGroupTags();
            },
            expand() { groupTagsExpanded = true; publishGroupTags(); },
            activate() {},
        },
    };
}

export function applyTagsOnGroupSelect() {
    publishGroupTags();
}

/**
 * Data ports for the bulk edit dialog's tag input; never reads its rendered chips.
 */
export function bulkTagInputUi(choose, ids) {
    return {
        search: term => findTagSuggestions(term, ids()),
        async choose(name) {
            const [tag] = await createNewTags([name]);
            if (tag) await choose(tag);
        },
        manage: () => onViewTagsListClick(),
    };
}

/** Opens the tag manager page. */
export async function onViewTagsListClick() {
    const opened = await newUi().tagManager.open();
    if ('error' in opened) toastr.error(opened.error);
}

/**
 * Fills the tag manager page while it is drawn (`attach`'s `stop` ends it). One page at a time: a later one takes
 * over.
 */
export function tagManagerUi() {
    return {
        /** @param {(view: import('../../packages/features/tags/page/types.ts').ManagerView) => void} show */
        attach(show) {
            const reloadSoon = debounce(() => { if (viewTagList === state) reloadViewTagList(); }, debounce_timeout.standard);
            /** @type {ViewTagList} */
            const state = {
                show, rows: [], search: '', statusKind: '', sort: power_user.tag_sort_mode, contains: '',
                endCursor: undefined, emptyCappedPages: 0, ownIds: new Set(), queued: new Set(), chain: Promise.resolve(),
            };
            viewTagList = state;
            const ports = {
                async move(id, placement) {
                    if (viewTagList !== state) return;
                    const row = state.rows.find(row => row.id === id);
                    const anchor = 'before' in placement ? placement.before : placement.after;
                    if (!row || id === anchor || !state.rows.some(row => row.id === anchor)) return;
                    const rows = state.rows.filter(row => row.id !== id);
                    rows.splice(rows.findIndex(row => row.id === anchor) + ('after' in placement ? 1 : 0), 0, row);
                    state.rows = rows;
                    publishViewTagList(state);
                    const mode = power_user.tag_sort_mode;
                    tagOrderChain = tagOrderChain.then(() => moveTagOnServer(id, placement, mode))
                        .catch(error => console.error(`Error moving tag ${id}:`, error));
                    await tagOrderChain;
                },
                search(value) { state.search = value; publishViewTagList(state); reloadSoon(); },
                sort(value) {
                    power_user.tag_sort_mode = value;
                    saveSettingsDebounced('power_user.tag_sort_mode');
                    publishViewTagList(state);
                    reloadViewTagList();
                    refreshUsedTagBars();
                    onFolderListChanged();
                },
                read: kind => void askForViewTags(kind),
                rename: renameTag,
                folder: setTagFolder,
                hide: setTagHidden,
                personal: setTagPersonal,
                openNameStyle: onTagNameStyleClick,
                remove: onTagDeleteClick,
                create: onTagCreateClick,
                backup: onTagsBackupClick,
                restore: onBackupRestoreClick,
                prune: onTagsPruneClick,
            };
            publishViewTagList(state);
            reloadViewTagList();
            return {
                ports,
                stop() {
                    if (viewTagList === state) viewTagList = null;
                    cancelDebounce(reloadSoon);
                    scheduleTagSweep();
                },
            };
        },
    };
}

function redrawAfterTagSortOrderChange() {
    printTagFilters();
    updateEntityRowTags(getAllRenderedEntityKeys());
}

/** @param {string} id */
function tagNameForWarning(id) {
    return tagsStore.get(id)?.name ?? id;
}

/**
 * @param {string} id
 * @param {string} anchorId
 * @param {{ id: string, reason: string }} rejection
 */
function tagMoveRejectedText(id, anchorId, rejection) {
    const tag = tagNameForWarning(id);
    const anchor = tagNameForWarning(anchorId);
    const prefix = `Couldn't move tag "${tag}" next to "${anchor}": `;
    const rejected = tagNameForWarning(rejection.id);
    switch (rejection.reason) {
        case 'deleted':
        case 'missing': return `${prefix}"${rejected}" was deleted.`;
        case 'unreadable': return `${prefix}the stored data of "${rejected}" couldn't be read.`;
        case 'unordered': return `${prefix}"${anchor}" is too far into the tags with no order.`;
        case 'no-room': return `${prefix}there was no room left in the order.`;
        default: return `${prefix}${rejection.reason}.`;
    }
}

let tagOrderChain = Promise.resolve();

/**
 * @param {string} id
 * @param {{ before: string } | { after: string }} placement
 * @param {string} mode
 */
async function moveTagOnServer(id, placement, mode) {
    const manual = mode === tag_sort_mode.MANUAL;
    const movesFolderEntries = folderEntrySignature(id) !== '' || showsFolderEntry(id);
    const anchorId = 'before' in placement ? placement.before : placement.after;
    let tagMove;
    try {
        const response = await fetch(manual ? '/api/tags/move' : '/api/tags/reorder', {
            method: 'POST',
            headers: getRequestHeaders(),
            body: JSON.stringify(manual ? { id, ...placement } : { id, ...placement, mode }),
            cache: 'no-cache',
        });
        if (!response.ok) {
            throw new Error(`Failed to move tag: ${response.statusText}`);
        }
        tagMove = await response.json();
    } catch (error) {
        console.error(`Error moving tag ${id}:`, error);
        toastr.error(`Couldn't move tag "${tagNameForWarning(id)}": the request failed. The order is unchanged.`, 'Moving Tag');
        refreshViewTagList();
        return;
    }

    if (tagMove.rejected?.length) {
        toastr.warning(tagMove.rejected.map(r => escapeHtml(tagMoveRejectedText(id, anchorId, r))).join('<br />'), 'Moving Tag', { escapeHtml: false });
        refreshViewTagList();
        for (const rejection of tagMove.rejected) {
            if (rejection.reason === 'deleted' || rejection.reason === 'missing') await resyncRejectedTag(rejection.id);
        }
        return;
    }

    const switchesToManual = !manual && power_user.tag_sort_mode !== tag_sort_mode.MANUAL;
    if (switchesToManual) {
        power_user.tag_sort_mode = tag_sort_mode.MANUAL;
        publishViewTagList(viewTagList);
        saveSettingsDebounced('power_user.tag_sort_mode');
    }

    if (viewTagList) {
        viewTagList.sort = tag_sort_mode.MANUAL;
        viewTagList.endCursor = undefined;
    }

    refreshUsedTagBars();
    if (switchesToManual || movesFolderEntries) onFolderListChanged();

    if (tagMove.queued) return;

    let changed = false;
    for (const { id: tagId, sort_order } of tagMove.sortOrders ?? []) {
        const tag = tagsStore.get(tagId);
        if (!tag || tag.sort_order === sort_order) continue;
        tag.sort_order = sort_order;
        noteStoredTagFields(tagId, { sort_order });
        changed = true;
    }
    if (changed) {
        redrawAfterTagSortOrderChange();
    }
}

/**
 * @param {Tag[]} serverTags
 * @returns {{ anyChanged: boolean, sortOrderChanged: boolean }}
 */
function takeInServerTagDefinitions(serverTags) {
    let sortOrderChanged = false;
    let anyChanged = false;
    let renderedWithout = false;
    for (const serverTag of serverTags) {
        if (!isTagObject(serverTag)) continue;
        const local = tagsStore.get(serverTag.id);
        if (local === serverTag) continue;
        if (!local) {
            if (tagIdsWithoutDefinition.delete(serverTag.id)) {
                addStoredTag(serverTag);
                anyChanged = true;
                renderedWithout = true;
            }
            continue;
        }
        if (!storedTagFields.has(local.id)) continue;
        const old = { ...local };
        const unstored = tagFieldsChangedOnObject(local).patch;
        takeServerTagFields(local, serverTag);
        if (unstored) Object.assign(local, unstored);
        for (const [field, redraw] of Object.entries(TAG_FIELD_REDRAWS)) {
            if (old[field] === local[field]) continue;
            anyChanged = true;
            if (field === 'sort_order') sortOrderChanged = true; else redraw(local);
        }
    }
    tagsStore.reindex();
    if (anyChanged) {
        publishGroupTags();
        publishCharacterTags();
        invalidateTagsFuseIndex();
        invalidateCharactersFuseIndex();
        invalidateGroupsFuseIndex();
        applyCharacterTagsToMessageDivs();
    }
    if (renderedWithout) redrawTagsOnScreen();
    return { anyChanged, sortOrderChanged };
}

/**
 * @returns {Promise<boolean>}
 */
async function rereadTagDefinitions() {
    const ids = tags.filter(tag => isTagObject(tag) && storedTagFields.has(tag.id)).map(tag => tag.id);
    const before = folderEntrySignaturesOf(ids);
    let sortOrderChanged = false;
    /** @type {{ id: string, replaceWithId?: string }[]} */
    const gone = [];
    let readAll = true;
    for (let i = 0; i < ids.length; i += TAG_REQUEST_MAX_IDS) {
        const chunk = ids.slice(i, i + TAG_REQUEST_MAX_IDS);
        /** @type {Record<string, string>} */
        const known = {};
        for (const id of chunk) known[id] = contentHashOf(storedTagFields.get(id));
        const tagLookup = await fetchTags('/api/tags/by-ids', { ids: chunk, known });
        if (!tagLookup || !Array.isArray(tagLookup.tags) || !Array.isArray(tagLookup.deletedIds)) {
            readAll = false;
            break;
        }
        if (takeInServerTagDefinitions(tagLookup.tags).sortOrderChanged) sortOrderChanged = true;
        gone.push(...deletedAndMergedTags(tagLookup));
    }
    await dropTagsLocally(gone);
    if (sortOrderChanged) redrawAfterTagSortOrderChange();
    refreshViewTagList();
    refreshUsedTagBars();
    folderEntriesChangedFrom(before);
    return readAll;
}

/** @type {number | null} */
let tagChangesSeq = null;
let tagsLoadedOnce = false;
let tagChangesAskQueued = false;

async function takeInTagChanges() {
    for (;;) {
        const page = await fetchTags('/api/tags/changes', { sinceSeq: tagChangesSeq });
        if (!page || typeof page.seq !== 'number') return;
        if (page.reset) {
            if (await rereadTagDefinitions()) tagChangesSeq = page.seq;
            return;
        }

        const changedTags = Array.isArray(page.tags) ? page.tags : [];
        const removed = Array.isArray(page.removed) ? page.removed : [];
        const changedIds = changedTags.filter(isTagObject).map(tag => tag.id);
        const before = folderEntrySignaturesOf(changedIds);
        const { sortOrderChanged } = takeInServerTagDefinitions(changedTags);
        const drops = removed
            .filter(removal => typeof removal?.id === 'string')
            .map(({ id, mergedInto }) => ({ id, replaceWithId: typeof mergedInto === 'string' ? mergedInto : undefined }));
        await dropTagsLocally(drops);
        if (sortOrderChanged) redrawAfterTagSortOrderChange();
        if (changedTags.length || removed.length) {
            refreshViewTagList();
            refreshUsedTagBars();
        }
        if (changedIds.some(id => before.get(id) === undefined)) onFolderListChanged();
        else folderEntriesChangedFrom(before);
        tagChangesSeq = page.seq;
        if (!page.hasMore) return;
    }
}

export function onTagsChanged() {
    if (!tagsLoadedOnce || tagChangesAskQueued) return;
    tagChangesAskQueued = true;
    tagOrderChain = tagOrderChain.then(() => {
        tagChangesAskQueued = false;
        return takeInTagChanges();
    }).catch(error => console.error('takeInTagChanges failed:', error));
}


/**
 * Compares two given tags and returns the compare result
 *
 * @param {Tag} a - First tag
 * @param {Tag} b - Second tag
 * @param {Map<string, number>} [counts=null] - Optional map of tag ID to usage count
 * @returns {number} The compare result
 */
function compareTagsForSort(a, b, counts = null) {
    // default sort: alphabetical, case insensitive
    const defaultSort = a.name.toLowerCase().localeCompare(b.name.toLowerCase());

    // sort on number of entries
    if (power_user.tag_sort_mode === tag_sort_mode.BY_ENTRIES) {
        const aCount = counts instanceof Map ? (counts.get(a.id) || 0) : 0;
        const bCount = counts instanceof Map ? (counts.get(b.id) || 0) : 0;
        return (bCount - aCount) || defaultSort;
    }

    // alphabetical sort
    if (power_user.tag_sort_mode === tag_sort_mode.ALPHABETICAL) {
        return defaultSort;
    }

    // manual sort
    if (a.sort_order !== undefined && b.sort_order !== undefined) {
        return a.sort_order - b.sort_order;
    } else if (a.sort_order !== undefined) {
        return -1;
    } else if (b.sort_order !== undefined) {
        return 1;
    } else {
        return defaultSort;
    }
}

/**
 * @param {import('../../packages/features/tags/page/Maintenance.tsx').MaintenanceView} view
 * @param {number} type
 * @param {import('./popup.js').PopupOptions} [options]
 */
async function showTagMaintenance(view) {
    return newUi().tagManager.maintenance(view);
}

/**
 * @param {object} result
 * @returns {string[]}
 */
function tagRestoreReportLines(result) {
    const lines = [];
    for (const json of result.invalidTags) {
        lines.push(`Tag object is invalid: ${json}.`);
    }
    for (const { id, name, existingId } of result.keptTags) {
        lines.push(existingId === id ? `Tag '${name}' with id ${id} already exists.` : `Tag with name '${name}' already exists.`);
    }
    for (const { id, name } of result.namesTaken) {
        lines.push(`Tag with id ${id} was not renamed to '${name}': another tag already has that name. Its other settings were restored.`);
    }
    for (const { id, name } of result.unreadableTags) {
        lines.push(`Tag '${name}' with id ${id} was not overwritten: its stored copy is unreadable.`);
    }
    for (const { key, value } of result.invalidKeys) {
        lines.push(`Tag map for key ${key} is invalid: ${value}.`);
    }
    for (const key of result.missingKeys) {
        lines.push(`Tag map key ${key || JSON.stringify(key)} does not exist as character or group.`);
    }
    for (const { key, tagIds } of result.undefinedTagIds) {
        lines.push(`Tag map key ${key}: not assigned, no such tag: ${tagIds.map(tagId => JSON.stringify(tagId)).join(', ')}.`);
    }
    for (const { key, tagIds } of result.deletedTagIds) {
        lines.push(`Tag map key ${key}: not assigned, the tag was deleted: ${tagIds.join(', ')}.`);
    }
    for (const { key, message } of result.failedKeys) {
        lines.push(`Tag map key ${key}: nothing assigned, its stored data couldn't be read: ${message}.`);
    }
    return lines;
}

/** @param {File | undefined} file */
async function onTagRestoreFile(file) {
    if (!file) {
        return;
    }

    const data = await parseJsonFile(file);

    if (!data) {
        toastr.warning('Empty file data', 'Tag Restore');
        return;
    }

    if (!data.tags || !data.tag_map || !Array.isArray(data.tags) || typeof data.tag_map !== 'object') {
        toastr.warning('Invalid file format', 'Tag Restore');
        return;
    }

    const firstPage = await postTagQuery({ sort: { field: tagQuerySortField() }, pageSize: 1 });
    const serverHasTags = firstPage === null || firstPage === 'invalid-cursor' || (firstPage.rows?.length ?? 0) > 0 || firstPage.more === true;
    let overwrite = false;
    if (serverHasTags) {
        overwrite = await showTagMaintenance({ kind: 'restore' });
    }

    /** @type {any} */
    let result = null;
    try {
        const response = await fetch('/api/tags/restore', {
            method: 'POST',
            headers: getRequestHeaders(),
            body: JSON.stringify({ tags: data.tags, tagMap: data.tag_map, overwrite, ...(isSwitchMap(data.tag_uses) ? { tagUses: data.tag_uses } : {}) }),
            cache: 'no-cache',
        });
        if (!response.ok) {
            throw new Error(`Failed to restore the tag backup: ${response.statusText}`);
        }
        result = await response.json();
        onTagUsesChanged(null);
    } catch (error) {
        console.error('Error restoring the tag backup:', error);
        toastr.error('The restore failed. Part of the backup may have been restored. Restoring it again is safe.', 'Tag Restore');
    }

    const warnings = result ? tagRestoreReportLines(result) : [];
    if (result && !await readTagDefinitionsFromServer([...result.createdTagIds, ...result.updatedTagIds])) {
        warnings.push('Could not read the restored tags back from the server. Reload the page to see them.');
    }

    if (warnings.length) {
        toastr.warning('Tags restored with warnings. Check console or click on this message for details.', 'Tag Restore', {
            timeOut: toastr.options.timeOut * 2, // Display double the time
            onclick: () => showTagMaintenance({ kind: 'restoreReport', lines: warnings }),
        });
        console.warn(`TAG RESTORE REPORT\n====================\n${warnings.join('\n')}`);
    }

    await rereadResidentEntityTagIds();

    printCharactersDebounced();
    refreshViewTagList();
    refreshUsedTagBars();
    onFolderListChanged();
}

function onBackupRestoreClick() {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = '.json';
    input.addEventListener('change', () => void onTagRestoreFile(input.files?.[0]));
    input.click();
}

async function onTagsBackupClick() {
    const timestamp = new Date().toISOString().split('T')[0].replace(/-/g, '');
    const filename = `tags_${timestamp}.json`;
    try {
        const response = await fetch('/api/tags/backup', {
            method: 'POST',
            headers: getRequestHeaders(),
            body: JSON.stringify({}),
            cache: 'no-cache',
        });
        if (!response.ok) throw new Error(response.statusText);
        const blob = await response.blob();
        JSON.parse(await blob.text());
        download(blob, filename, 'application/json');
    } catch (error) {
        console.error('Tag backup failed:', error);
        toastr.error(t`The tag backup could not be made.`, t`Tag Backup`);
    }
}

const TAG_PRUNE_BATCH_SIZE = 500;

async function onTagsPruneClick() {
    let unusedCount;
    try {
        const response = await fetch('/api/tags/unused-count', { method: 'POST', headers: getRequestHeaders(), body: '{}', cache: 'no-cache' });
        if (!response.ok) throw new Error(response.statusText);
        unusedCount = Number((await response.json()).count);
    } catch (error) {
        console.error('Error counting unused tags:', error);
        toastr.error(t`Could not check which tags are unused. Nothing was pruned.`);
        return;
    }

    if (!unusedCount) {
        toastr.info(t`No unused tags found.`);
        return;
    }

    const confirm = await showTagMaintenance({ kind: 'prune', count: unusedCount });

    if (!confirm) {
        return;
    }

    let remaining = unusedCount;
    const prunedIds = new Set();
    try {
        while (remaining > 0) {
            const response = await fetch('/api/tags/prune', {
                method: 'POST',
                headers: getRequestHeaders(),
                body: JSON.stringify({ limit: Math.min(remaining, TAG_PRUNE_BATCH_SIZE) }),
                cache: 'no-cache',
            });
            if (!response.ok) throw new Error(response.statusText);
            const { deleted, more } = await response.json();
            for (const id of deleted) prunedIds.add(id);
            remaining -= deleted.length;
            if (!more) break;
        }
    } catch (error) {
        console.error('Error pruning unused tags:', error);
        toastr.error(t`Pruning unused tags failed partway. Some unused tags may remain.`);
    }

    if (prunedIds.size) {
        let write = 0;
        for (const tag of tags) {
            if (!prunedIds.has(tag.id)) tags[write++] = tag;
        }
        tags.length = write;
        for (const id of prunedIds) storedTagFields.delete(id);
        tagsStore.reindex();
        invalidateTagsFuseIndex();
        invalidateCharactersFuseIndex();
        invalidateGroupsFuseIndex();
    }

    printTagFilters();
    refreshViewTagList();
}

/** @returns {Promise<string | null>} the new tag's id */
async function onTagCreateClick() {
    const tag = newTagWithoutOrder('New Tag');
    const outcome = await createTagOnServer(tag, { freeName: true });
    if (outcome === 'failed') {
        toastr.error(t`Check the server connection and try again.`, t`Tags could not be created`);
    }
    if (outcome !== 'stored') return null;
    await eventSource.emit(event_types.SETTINGS_UPDATED);
    await showOwnTagInViewList(tag.id);

    printTagFilters();
    return tag.id;
}

/** @param {string} id */
async function onTagNameStyleClick(id) {
    const thing = tagsStore.get(id)?.thing;
    if (!thing) return;
    const rejected = await newUi().nameStyles.open(thing);
    if (rejected) toastr.error(rejected);
}

/** @param {string} id */
/**
 * @param {string} id
 * @param {boolean} hidden
 */
async function setTagHidden(id, hidden) {
    if (!tagsStore.get(id)) return;
    const outcome = await storeTagField(id, 'is_hidden_on_character_card', hidden);
    if (outcome === 'failed') {
        tellTagEditFailed(id, hidden ? t`It was not hidden on character cards.` : t`It was not shown on character cards.`);
        throw text`Not saved. Check the server connection and try again.`;
    }
}

/**
 * @param {string} id
 * @param {boolean} personal
 */
async function setTagPersonal(id, personal) {
    if (!tagsStore.get(id)) return;
    const outcome = await storeTagField(id, 'personal', personal);
    if (outcome === 'failed') {
        tellTagEditFailed(id, personal ? t`It was not made personal by default.` : t`It was not made public by default.`);
        throw text`Not saved. Check the server connection and try again.`;
    }
}

/** @param {string} tagId */
function redrawRowsAfterTagHiddenChange(tagId) {
    if (tagChangeAffectsCurrentView([tagId])) {
        printCharactersDebounced();
    } else {
        redrawUncachedRows();
    }
}

/**
 * @param {string} id
 * @param {string} type a TAG_FOLDER_TYPES key
 */
async function setTagFolder(id, type) {
    if (!tagsStore.get(id) || !Object.hasOwn(TAG_FOLDER_TYPES, type)) return;
    const outcome = await storeTagField(id, 'folder_type', type);
    if (outcome === 'failed') {
        tellTagEditFailed(id, t`Its folder type was not changed.`);
        throw text`Not saved. Check the server connection and try again.`;
    }
}

async function onTagDeleteClick(id) {
    const tag = tagsStore.get(id);

    if (!tag) return;
    const result = await newUi().tagManager.delete({ id, name: tag.name, thing: tag.thing }, {
        async search(term) {
            const page = await searchTagsByName(term);
            if (!page) throw text`The tags could not be loaded.`;
            return page.rows.map(tag => ({ id: tag.id, name: tag.name, thing: tag.thing }));
        },
    });
    if (!result) return;
    const selected = result.mergeInto;
    const mergeTagId = selected?.id ?? null;
    const mergeTagName = selected?.name ?? null;
    const title = t`Delete Tag`;

    const deletion = await deleteTagOnServer(id, mergeTagId);
    if (!deletion) {
        toastr.error(t`'${tag.name}' could not be deleted.`, title);
        return;
    }

    const rejection = deletion.rejected[0];
    if (rejection) {
        const reason = TAG_REJECTION_REASONS[rejection.reason] ?? rejection.reason;
        if (rejection.id === mergeTagId) {
            toastr.warning(t`'${tag.name}' was not deleted: '${mergeTagName}', the tag to merge it into, ${reason}.`, title);
        } else {
            toastr.warning(t`'${tag.name}' ${reason}.`, title);
        }
        await resyncRejectedTag(rejection.id);
        return;
    }

    const { mergedInto, target } = deletion;
    if (target) mergeServerTagDefinitions([target]);
    const filters = await dropTagLocally(id, { replaceWithId: mergedInto ?? undefined });
    await eventSource.emit(event_types.SETTINGS_UPDATED);
    refreshViewTagList();

    const lines = [mergedInto ? t`'${tag.name}' deleted and merged into '${target.name}'.` : t`'${tag.name}' deleted.`];
    if (mergedInto && mergedInto !== mergeTagId) {
        lines.push(t`'${mergeTagName}' had itself been merged into '${target.name}'.`);
    }
    if (filters.hadFilter) {
        if (filters.moved) lines.push(t`The filter on it now filters by '${target.name}'.`);
        else if (mergedInto) lines.push(t`The filter on it was removed: '${target.name}' keeps its own.`);
        else lines.push(t`The filter on it was removed.`);
    }
    toastr.success(lines.join(' '), title);
}

/**
 * @param {string} id
 * @param {string} name
 */
async function renameTag(id, name) {
    if (!tagsStore.get(id)) return;
    const outcome = await storeTagField(id, 'name', name);
    if (outcome === 'failed') {
        tellTagEditFailed(id, t`It was not renamed.`);
        throw text`Not renamed. Check the server connection and try again.`;
    }
    if (outcome !== 'stored') return;
    applyCharacterTagsToMessageDivs();
    await showOwnTagInViewList(id);
}

/**
 * Clears all tags assigned to a given entity key (e.g. the character/group was deleted, so there's nothing
 * left to keep them assigned to).
 * Exported so other modules (group-chats.js, script.js) don't need to reach into `removeKeyTagIds()` directly.
 * @param {string} key - entity key (character avatar or group id)
 */
export function removeEntityTags(key) {
    removeKeyTagIds(key);
}

const VIEW_TAG_PAGE_SIZE = 100;
const VIEW_TAG_MAX_PAGE_SIZE = 500;
const VIEW_TAG_EMPTY_CAPPED_PAGES = 5;
const VIEW_TAG_PINNED_MAX = 50;

/**
 * State of the open tag manager. Rows are read from /api/tags/query in `sort` order and matching `contains`, from the
 * start onward as the page asks for more; pinned rows above them are tags created or renamed here that aren't loaded
 * yet.
 * @typedef {object} ViewTagList
 * @property {(view: import('../../packages/features/tags/page/types.ts').ManagerView) => void} show
 * @property {{ id: string, count: number, approximate: boolean, pinned: boolean }[]} rows
 * @property {string} search
 * @property {'' | 'loading' | 'failed' | 'paused' | 'end'} statusKind
 * @property {string} sort tag_sort_mode of the rows.
 * @property {string} contains Search text the rows match.
 * @property {string | null | undefined} endCursor Cursor after the last row. null: end of list. undefined: unknown;
 *   derived from the last row's id when needed.
 * @property {number} emptyCappedPages Consecutive reads the server's work cap cut short with no rows.
 * @property {Set<string>} ownIds Tags created or renamed here since the last load from the start.
 * @property {Set<string>} queued Pending read kinds; each kind is queued at most once.
 * @property {Promise<void>} chain Serializes reads in request order.
 */

/** @type {ViewTagList | null} */
let viewTagList = null;

/** @param {ViewTagList | null} state */
function publishViewTagList(state) {
    if (!state) return;
    state.show({
        rows: state.rows.flatMap(row => {
            const tag = tagsStore.get(row.id);
            if (!tag) return [];
            const folder = Object.hasOwn(TAG_FOLDER_TYPES, tag.folder_type ?? '') ? tag.folder_type : TAG_FOLDER_DEFAULT_TYPE;
            return [{ ...row, name: tag.name, thing: tag.thing, hidden: Boolean(tag.is_hidden_on_character_card), personal: tag.personal === true, folder }];
        }),
        sort: /** @type {any} */ (power_user.tag_sort_mode), search: state.search, status: state.statusKind,
    });
}

/** @param {ViewTagList} state */
function listedViewTags(state) { return state.rows.filter(row => !row.pinned); }

/**
 * @param {ViewTagList} state
 * @param {'' | 'loading' | 'failed' | 'paused' | 'end'} kind
 */
function setViewTagStatus(state, kind) {
    state.statusKind = kind;
    publishViewTagList(state);
}

/**
 * @param {ViewTagList} state
 * @param {object} read
 * @param {string | null} [read.cursor]
 * @param {number} read.pageSize
 * @param {string[]} [read.ids]
 * @param {boolean} [read.counts]
 * @returns {Promise<{ rows: Tag[], cursor: string | null, more: boolean, counts?: Record<string, number>, approximate?: string[] } | 'invalid-cursor' | null>}
 */
async function queryViewTags(state, { cursor = null, pageSize, ids, counts = true }) {
    const filter = ids ? { ids } : state.contains ? { contains: state.contains } : {};
    return postTagQuery({ filter, sort: { field: state.sort }, pageSize, cursor, counts });
}

/**
 * @param {ViewTagList} state
 * @param {string} id
 * @returns {Promise<string | null | undefined>}
 */
async function viewTagCursorAfter(state, id) {
    const tagPage = await queryViewTags(state, { ids: [id], pageSize: 1, counts: false });
    if (!tagPage || tagPage === 'invalid-cursor') return undefined;
    return tagPage.rows.length && typeof tagPage.cursor === 'string' ? tagPage.cursor : null;
}

/**
 * @param {{ rows: Tag[], counts?: Record<string, number>, approximate?: string[] }} tagPage
 * @param {(id: string) => boolean} [keepsId]
 * @returns {ViewTagList['rows']}
 */
function makeViewTagRows(tagPage, keepsId = () => true) {
    mergeServerTagDefinitions(tagPage.rows.filter(row => isTagObject(row) && !tagIdsBeingCreated.has(row.id)));
    return tagPage.rows.filter(row => isTagObject(row) && keepsId(row.id) && tagsStore.has(row.id))
        .map(row => ({ id: row.id, count: tagPage.counts?.[row.id] ?? 0, approximate: tagPage.approximate?.includes(row.id) ?? false, pinned: false }));
}

/**
 * @param {ViewTagList} state
 */
async function syncPinnedViewTags(state) {
    const listed = new Set(listedViewTags(state).map(row => row.id));
    for (const id of [...state.ownIds]) {
        if (!tagsStore.has(id)) state.ownIds.delete(id);
    }
    const kept = [...state.ownIds].filter(id => !listed.has(id));
    state.rows = state.rows.filter(row => !row.pinned || kept.includes(row.id));
    const missing = kept.filter(id => !state.rows.some(row => row.pinned && row.id === id));
    if (!missing.length) return;
    const tagPage = await queryViewTags(state, { ids: missing, pageSize: missing.length });
    if (!tagPage || tagPage === 'invalid-cursor') return;
    const stillListed = new Set(listedViewTags(state).map(row => row.id));
    const rows = makeViewTagRows(tagPage, id => !stillListed.has(id)).map(row => ({ ...row, pinned: true }));
    state.rows = [...state.rows.filter(row => row.pinned), ...rows, ...listedViewTags(state)];
    publishViewTagList(state);
}

/**
 * @param {ViewTagList} state
 * @returns {Promise<boolean>}
 */
async function reloadViewTags(state) {
    state.sort = power_user.tag_sort_mode;
    state.contains = state.search.trim();
    setViewTagStatus(state, 'loading');
    const tagPage = await queryViewTags(state, { pageSize: VIEW_TAG_PAGE_SIZE });
    if (!tagPage || tagPage === 'invalid-cursor') {
        setViewTagStatus(state, 'failed');
        return false;
    }

    const rows = makeViewTagRows(tagPage);
    state.rows = [...state.rows.filter(row => row.pinned), ...rows];
    state.endCursor = tagPage.cursor;
    state.emptyCappedPages = 0;
    await syncPinnedViewTags(state);
    setViewTagStatus(state, tagPage.cursor === null ? 'end' : '');
    // The page asks for more as the last row comes into view; with no row, there is none to.
    if (!rows.length && tagPage.cursor !== null) void askForViewTags('after');
    return true;
}

/**
 * @param {ViewTagList} state
 * @returns {Promise<boolean>}
 */
async function loadViewTagsAfter(state) {
    if (state.endCursor === null) return false;
    setViewTagStatus(state, 'loading');

    let cursor = state.endCursor;
    /** @type {Awaited<ReturnType<typeof queryViewTags>>} */
    let tagPage = null;
    for (let attempt = 0; attempt < 2; attempt++) {
        if (cursor === undefined) {
            const lastId = listedViewTags(state).at(-1)?.id;
            if (!lastId) return reloadViewTags(state);
            cursor = await viewTagCursorAfter(state, lastId);
            if (cursor === null) {
                setViewTagStatus(state, '');
                return refreshViewTags(state);
            }
            if (cursor === undefined) break;
        }
        tagPage = await queryViewTags(state, { cursor, pageSize: VIEW_TAG_PAGE_SIZE });
        if (tagPage !== 'invalid-cursor') break;
        cursor = undefined;
    }
    if (!tagPage || tagPage === 'invalid-cursor') {
        setViewTagStatus(state, 'failed');
        return false;
    }

    const listed = new Set(listedViewTags(state).map(row => row.id));
    const added = makeViewTagRows(tagPage, id => !listed.has(id));
    state.rows = [...state.rows, ...added];
    state.endCursor = tagPage.cursor;
    state.emptyCappedPages = tagPage.rows.length === 0 && tagPage.more ? state.emptyCappedPages + 1 : 0;
    await syncPinnedViewTags(state);

    if (tagPage.cursor === null) {
        setViewTagStatus(state, 'end');
        return false;
    }
    if (state.emptyCappedPages >= VIEW_TAG_EMPTY_CAPPED_PAGES) {
        state.emptyCappedPages = 0;
        setViewTagStatus(state, 'paused');
        return false;
    }
    setViewTagStatus(state, '');
    // The last row is the one already in view, so the page won't ask again.
    if (!added.length) void askForViewTags('after');
    return true;
}

/**
 * Reads the loaded rows again from the start, as many as are loaded (at most VIEW_TAG_MAX_PAGE_SIZE).
 * @param {ViewTagList} state
 * @returns {Promise<boolean>}
 */
async function refreshViewTags(state) {
    const loaded = listedViewTags(state).map(row => row.id);
    const pageSize = Math.min(VIEW_TAG_MAX_PAGE_SIZE, Math.max(VIEW_TAG_PAGE_SIZE, loaded.length));
    const tagPage = await queryViewTags(state, { pageSize });
    if (!tagPage || tagPage === 'invalid-cursor') return false;

    const rows = makeViewTagRows(tagPage);
    state.rows = [...state.rows.filter(row => row.pinned), ...rows];
    state.endCursor = tagPage.cursor;
    state.emptyCappedPages = 0;
    await syncPinnedViewTags(state);
    setViewTagStatus(state, tagPage.cursor === null ? 'end' : '');
    return true;
}

/**
 * @param {'reload' | 'refresh' | 'after'} kind
 * @returns {Promise<void>}
 */
function askForViewTags(kind) {
    const state = viewTagList;
    if (!state) return Promise.resolve();
    if (state.queued.has(kind)) return state.chain;
    state.queued.add(kind);
    state.chain = state.chain.then(async () => {
        state.queued.delete(kind);
        if (viewTagList !== state) return;
        const loaders = { reload: reloadViewTags, refresh: refreshViewTags, after: loadViewTagsAfter };
        await loaders[kind](state);
    }).catch(error => console.error('Manage Tags: read failed:', error));
    return state.chain;
}

function reloadViewTagList() {
    viewTagList?.ownIds.clear();
    return askForViewTags('reload');
}

function refreshViewTagList() {
    publishGroupTags();
    return askForViewTags('refresh');
}

/**
 * Keeps a tag created or renamed here in the list, pinned above the rest while its own place isn't loaded.
 * @param {string} id
 */
async function showOwnTagInViewList(id) {
    const state = viewTagList;
    if (!state) return;
    state.ownIds.add(id);
    if (state.ownIds.size > VIEW_TAG_PINNED_MAX) state.ownIds.delete(state.ownIds.values().next().value);
    await refreshViewTagList();
}

/**
 * Function to apply character tags to message divs when rendering the chat
 * @param {object} options Options for applying character tags
 * @param {number|number[]} [options.mesIds=[]] An id or array of message IDs to filter by.
 * If empty, all messages will be processed.
 * @returns {void}
 * @description This function iterates through the chat messages and applies character tags
 */
export function applyCharacterTagsToMessageDivs({ mesIds = [] } = {}) {
    try {
        const messagesFilter = buildMessagesFilter(mesIds);
        const messages = $('#chat').children(messagesFilter);

        // Clear existing tags
        messages.each(function () {
            const element = this; // Get the raw DOM element

            for (const attr of [...element.attributes]) {
                if (attr.name.startsWith('data-char-tag-') || attr.name === 'data-char-tags') {
                    element.removeAttribute(attr.name);
                }
            }
        });

        const characterTagsCache = new Map();

        // Iterate each message div
        messages.each(function () {
            const $this = $(this); // Store the jQuery object
            const avatarFileName = extractCharacterAvatar($this.find('.avatar img').attr('src'));

            if (!avatarFileName) {
                return;
            }

            let tagsForCharacter = characterTagsCache.get(avatarFileName);

            // If tags are NOT in the cache, compute and store them
            if (!tagsForCharacter) {
                const tagIds = getTagIdsForKey(avatarFileName);
                if (tagIds?.length) {
                    const tagNames = cachedTagsForIds(tagIds).map(tag => tag.name).filter(Boolean);

                    if (tagNames.length) {
                        tagsForCharacter = {
                            tagNames,
                            joinedTagNames: tagNames
                                .map(name => name?.replace(/,/g, ' ')) // replace commas with spaces to avoid issues with tag names containing commas
                                .join(','),
                        };
                        // Add the newly computed tags to the cache
                        characterTagsCache.set(avatarFileName, tagsForCharacter);
                    }
                }
            }

            // If we have tags (either from cache or newly computed), apply them
            if (tagsForCharacter) {
                applyTags($this, tagsForCharacter);
            }
        });
    } catch (error) {
        console.error('Error applying character tags to message divs:', error);
    }
}

/**
 * Builds a jQuery selector string to filter messages by their IDs.
 * @param {number|number[]} mesIds - An id or array of message IDs to filter by.
 * @returns {string} A jQuery selector string that matches messages with the specified IDs.
 * If mesIds is empty, it returns '.mes' to select all messages.
 * @example
 * buildMessagesFilter([1, 5]); // Returns '.mes[mesid="1"],.mes[mesid="5"]'
 * buildMessagesFilter([]); // Returns '.mes'
 */
function buildMessagesFilter(mesIds) {
    const allMessages = '.mes';

    if (!mesIds) {
        return allMessages; // If no mesIds provided, select all messages
    }

    const mesIdsArray = Array.isArray(mesIds) ? mesIds : [mesIds];

    if (mesIdsArray?.length) {
        // Create a valid jQuery selector for multiple attribute values.
        // Example output: '.mes[mesid="1"],.mes[mesid="5"]'
        return mesIdsArray.map(id => `.mes[mesid="${id}"]`).join(',');
    }

    // If mesIds is empty, select all messages.
    return allMessages;
}

/**
 * Helper function to apply all necessary data attributes to a DOM element.
 * @param {JQuery<HTMLElement>} $element - The jQuery object for the message div.
 * @param {object} tagData - An object containing tag information.
 * @param {string[]} tagData.tagNames - An array of tag names.
 * @param {string} tagData.joinedTagNames - A comma-separated string of tag names.
 */
function applyTags($element, tagData) {
    $element.attr('data-char-tags', tagData.joinedTagNames);
    tagData.tagNames.forEach(tagName => {
        const normalizedTagName = normalizeTagName(tagName);

        if (!normalizedTagName) {
            return; // Skip empty tag names
        }

        $element.attr(`data-char-tag-${normalizedTagName}`, '');
    });
}

/**
 * Normalizes a tag name by trimming, converting spaces to hyphens, replacing accented characters,
 * removing special characters, and converting to lowercase.
 * @param {string} name The tag name to normalize.
 * @returns {string} The normalized tag name.
 */
function normalizeTagName(name) {
    if (!name?.trim()) {
        return '';
    }

    // Normalize the tag name by trimming, converting spaces to hyphens, replacing accented characters, removing special characters, and converting to lowercase
    return name.trim()
        .normalize('NFD') // Normalize accented characters
        .replace(/[\u0300-\u036f]/g, '') // Remove diacritical marks
        .replace(/[^a-zA-Z0-9\s_-]/g, '') // Remove special characters except spaces, underscores, and hyphens
        .replace(/[\s_]+/g, '-') // Replace spaces and underscores with hyphens
        .toLowerCase();
}

/**
 * Extracts the character avatar file name from the avatar source URL.
 * @param {string} avatarSrc The source URL of the character avatar.
 * @returns {string|null} The normalized avatar file name, or null if the input is falsy or doesn't contain a valid file name.
 */
function extractCharacterAvatar(avatarSrc) {
    if (!avatarSrc) {
        return null;
    }

    try {
        const url = new URL(avatarSrc, window.location.origin);
        return url?.searchParams.get('file');
    } catch (error) {
        console.error('Unable to parse character avatar using avatarSrc', avatarSrc, error);
        return null;
    }
}

function restoreSavedTagFilters() {
    try {
        // Lists not rendered yet; their filters' tags are then read in one batch.
        for (const list of characterLists()) if (!list.ui()) loadFilterStatesForContext(list.filter);
    } catch (e) {
        console.warn('Failed to restore actionable filter states from account storage', e);
    }
}

export function initTags() {
    eventSource.on(event_types.CHARACTER_PAGE_LOADED, scheduleTagSweep);


    $(document).on('mouseenter', '.tag', function () {
        const name = this.querySelector('.tag_name');
        if (!(name instanceof HTMLElement) || name.classList.length > 1) return;
        const cut = name.scrollWidth > name.clientWidth;
        if (cut && !this.hasAttribute('title')) {
            this.setAttribute('title', name.textContent ?? '');
            this.dataset.titleFromName = '';
        } else if (!cut && this.dataset.titleFromName !== undefined) {
            this.removeAttribute('title');
            delete this.dataset.titleFromName;
        }
    });
    eventSource.makeFirst(event_types.CHAT_CHANGED, () => selected_group ? applyTagsOnGroupSelect() : applyTagsOnCharacterSelect());

    restoreSavedTagFilters();
}
