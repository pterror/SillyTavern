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

const pageFilter = filterHelper();
const groupCandidatesFilter = filterHelper();
const groupMembersFilter = filterHelper();

mock.module('../public/script.js', () => ({
    getCurrentCharacter: noop,
    getSelectionState: () => ({}),
    saveSettingsDebounced: noop,
    menu_type: '',
}));
const listOf = (/** @type {ReturnType<typeof filterHelper>} */ filter) => ({
    filter, rowsElement: () => null, folders: { shows: () => false, listChanged: noop },
});
const pageList = listOf(pageFilter);
// The Characters page list, then the group editor's candidates and members lists.
const lists = [pageList, listOf(groupCandidatesFilter), listOf(groupMembersFilter)];
mock.module('../public/scripts/character-list.js', () => ({
    characterLists: () => lists,
    characterListOf: helper => lists.find(list => list.filter === helper),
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
mock.module('../public/scripts/group-chats.js', () => ({ selected_group: null }));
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

describe('tagsStore sweep', () => {
    beforeAll(async () => {
        jest.useFakeTimers();
        tagsModule = await import('../public/scripts/tags.js');
    });

    afterAll(() => {
        jest.useRealTimers();
    });

    test('keeps tags a list filter selects or excludes and drops unreferenced ones', () => {
        pageFilter.data.selected = ['selected-on-list'];
        groupCandidatesFilter.data.excluded = ['excluded-on-candidates'];
        groupMembersFilter.data.selected = ['selected-on-members'];

        load(['selected-on-list', 'excluded-on-candidates', 'selected-on-members', 'held-by-nothing']);

        const { tagsStore } = tagsModule;
        expect(tagsStore.has('selected-on-list')).toBe(true);
        expect(tagsStore.has('excluded-on-candidates')).toBe(true);
        expect(tagsStore.has('selected-on-members')).toBe(true);
        expect(tagsStore.has('held-by-nothing')).toBe(false);
    });

    test('drops tags once their filters are cleared', () => {
        pageFilter.data.selected = [];
        groupCandidatesFilter.data.excluded = [];
        groupMembersFilter.data.selected = [];

        load(['another-tag']);

        const { tagsStore } = tagsModule;
        expect(tagsStore.has('selected-on-list')).toBe(false);
        expect(tagsStore.has('excluded-on-candidates')).toBe(false);
        expect(tagsStore.has('selected-on-members')).toBe(false);
    });
});
