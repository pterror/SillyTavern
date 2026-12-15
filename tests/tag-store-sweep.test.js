import { afterAll, beforeAll, describe, expect, jest, test, mock } from 'bun:test';
import { Window } from 'happy-dom';

const window = new Window({ url: 'http://localhost:8000/' });
globalThis.document = /** @type {any} */ (window.document);

const noop = () => {};

/** @param {{ selected?: string[], excluded?: string[] }} tagFilter */
function filterHelper(tagFilter = {}) {
    const data = { selected: [], excluded: [], ...tagFilter };
    return {
        data,
        getFilterData: type => (type === 'tag' ? data : undefined),
        setFilterData: noop,
    };
}

const entitiesFilter = filterHelper();
const groupCandidatesFilter = filterHelper();
const groupMembersFilter = filterHelper();

mock.module('../public/script.js', () => ({
    getCurrentCharacter: noop,
    getSelectionState: () => ({}),
    saveSettingsDebounced: noop,
    menu_type: '',
}));
const drawerList = { filter: entitiesFilter, rowsElement: () => null, folders: { shows: () => false, listChanged: noop } };
mock.module('../public/scripts/character-list.js', () => ({
    characterLists: () => [drawerList],
    characterListOf: helper => (helper === entitiesFilter ? drawerList : undefined),
    drawerCharacterList: () => drawerList,
    printCharactersDebounced: noop,
    getUncachedRowTagIds: () => new Map(),
    setUncachedRowTagIds: noop,
    redrawUncachedRows: noop,
}));
mock.module('../public/scripts/request-headers.js', () => ({ getRequestHeaders: () => ({}) }));
mock.module('../public/scripts/events.js', () => ({ eventSource: { on: noop, emit: async () => {} }, event_types: {} }));
mock.module('../public/scripts/character-store.js', async () => {
    const { EntityStore } = await import('../public/scripts/entity-store.js');
    const characters = [];
    return { characters, charactersStore: new EntityStore(characters, c => c.avatar) };
});
mock.module('../public/scripts/filters.js', () => {
    const FILTER_STATES = {
        SELECTED: { key: 'SELECTED', class: 'selected' },
        EXCLUDED: { key: 'EXCLUDED', class: 'excluded' },
        UNDEFINED: { key: 'UNDEFINED', class: 'undefined' },
    };
    return {
        FILTER_TYPES: { SEARCH: 'search', TAG: 'tag', FAV: 'fav', GROUP: 'group' },
        FILTER_STATES,
        DEFAULT_FILTER_STATE: 'UNDEFINED',
        isFilterState: (a, b) => (a?.key ?? a) === (b?.key ?? b),
        FilterHelper: class {},
    };
});
mock.module('../public/scripts/group-chats.js', () => ({
    groupCandidatesFilter,
    groupMembersFilter,
    selected_group: null,
    refreshGroupRowTags: noop,
    getGroupRowTagIds: () => new Map(),
    setGroupRowTagIds: noop,
}));
mock.module('../public/scripts/group-store.js', async () => {
    const { EntityStore } = await import('../public/scripts/entity-store.js');
    return { groupsStore: new EntityStore([], g => g.id) };
});
mock.module('../public/scripts/utils.js', () => ({
    download: noop,
    onlyUnique: (value, index, array) => array.indexOf(value) === index,
    parseJsonFile: noop,
    uuidv4: () => 'uuid',
    flashHighlight: noop,
    equalsIgnoreCaseAndAccents: (a, b) => a === b,
    includesIgnoreCaseAndAccents: (a, b) => String(a).includes(b),
    removeFromArray: noop,
    debounce: fn => Object.assign(fn, { cancel: noop }),
    cancelDebounce: noop,
    escapeHtml: s => s,
}));
mock.module('../public/scripts/power-user.js', () => ({
    power_user: {},
    invalidateCharactersFuseIndex: noop,
    invalidateGroupsFuseIndex: noop,
    invalidateTagsFuseIndex: noop,
}));
mock.module('../public/scripts/popup.js', () => ({ POPUP_RESULT: {}, POPUP_TYPE: {} }));
mock.module('../public/scripts/i18n.js', () => ({ t: (strings, ...values) => String.raw(strings, ...values) }));
mock.module('../public/scripts/view-state.js', () => ({
    setViewState: noop,
    viewState: (_name, fallback) => fallback,
}));
mock.module('../public/scripts/util/underlay-clip.js', () => ({
    refreshUnderlayClips: noop,
    registerUnderlayClip: noop,
    scrollContainerOf: noop,
    underlayClip: noop,
}));
mock.module('../public/scripts/tags-cache.js', () => ({ dropOldTagsCache: noop }));
mock.module('../public/scripts/new-ui-page.js', () => ({ newUi: noop, newUiStarted: () => false }));
mock.module('../public/scripts/names.js', () => ({ addNameStyles: noop }));

/** @type {typeof import('../public/scripts/tags.js')} */
let tagsModule;

const SWEEP_DELAY_MS = 2000;

/** @param {string} id */
function tagDefinition(id) {
    return { id, name: id, folder_type: 'NONE', sort_order: 0, color: '', color2: '', create_date: 1 };
}

/** @param {string[]} ids */
function load(ids) {
    tagsModule.mergeServerTagDefinitions(ids.map(tagDefinition));
    jest.advanceTimersByTime(SWEEP_DELAY_MS);
}

describe('tag store sweep', () => {
    beforeAll(async () => {
        jest.useFakeTimers();
        tagsModule = await import('../public/scripts/tags.js');
    });

    afterAll(() => {
        jest.useRealTimers();
    });

    test('keeps a tag a list filter selects or excludes, and lets go of one nothing holds', () => {
        entitiesFilter.data.selected = ['selected-on-list'];
        groupCandidatesFilter.data.excluded = ['excluded-on-candidates'];
        groupMembersFilter.data.selected = ['selected-on-members'];

        load(['selected-on-list', 'excluded-on-candidates', 'selected-on-members', 'held-by-nothing']);

        const { tagsStore } = tagsModule;
        expect(tagsStore.has('selected-on-list')).toBe(true);
        expect(tagsStore.has('excluded-on-candidates')).toBe(true);
        expect(tagsStore.has('selected-on-members')).toBe(true);
        expect(tagsStore.has('held-by-nothing')).toBe(false);
    });

    test('lets go of a tag once its filter is cleared', () => {
        entitiesFilter.data.selected = [];
        groupCandidatesFilter.data.excluded = [];
        groupMembersFilter.data.selected = [];

        load(['another-tag']);

        const { tagsStore } = tagsModule;
        expect(tagsStore.has('selected-on-list')).toBe(false);
        expect(tagsStore.has('excluded-on-candidates')).toBe(false);
        expect(tagsStore.has('selected-on-members')).toBe(false);
    });
});
