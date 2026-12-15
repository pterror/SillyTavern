import { describe, test, expect, jest, beforeEach, beforeAll, afterEach, mock } from 'bun:test';

function makeChainable() {
    const target = () => makeChainable();
    return new Proxy(target, {
        get: () => () => makeChainable(),
        apply: () => makeChainable(),
    });
}
global.$ = makeChainable();
global.jQuery = (fn) => { if (typeof fn === 'function') fn(); return makeChainable(); };
global.CSS = { supports: () => true };
if (typeof global.document === 'undefined') global.document = {};

const existsMock = jest.fn();
const getManyMock = jest.fn();
const getMock = jest.fn();

/** @type {{avatar: string, name: string}[]} */
const characters = [];
/** @type {Map<string, {avatar: string, name: string}>} */
let charactersById;

const charactersStoreMock = {
    get: (id) => charactersById.get(id),
    has: (id) => charactersById.has(id),
    onChange: () => () => {},
};

mock.module('../public/scripts/new-ui-page.js', () => ({
    newUiStarted: () => false,
    newUi: () => ({ groupLists: { editor: { show: jest.fn() } } }),
    onceStarted: () => () => {},
}));

mock.module('../public/lib.js', () => ({ Fuse: class {} }));
mock.module('../public/scripts/text-box-editor.js', () => ({ textBox: jest.fn() }));

mock.module('../public/scripts/power-user.js', () => ({
    power_user: {},
    sortEntitiesList: jest.fn(),
    invalidateGroupsFuseIndex: jest.fn(),
    externalMediaForbidden: () => true,
    showsGroupChatQueue: () => false,
}));

mock.module('../public/scripts/RossAscends-mods.js', () => ({
    RA_CountCharTokens: jest.fn(),
    humanizedDateTime: jest.fn(),
    dragElement: jest.fn(),
    showHotswapFavs: jest.fn(), renderHotswap: jest.fn(),
    getMessageTimeStamp: jest.fn(),
}));

mock.module('../public/scripts/constants.js', () => ({
    debounce_timeout: { quick: 100 },
}));

mock.module('../public/scripts/character-repository.js', () => ({
    characterRepository: {
        exists: existsMock,
        getMany: getManyMock,
        get: getMock,
    },
}));

mock.module('../public/script.js', () => ({
    _snapshotMessages: jest.fn(),
    requestChatOpen: jest.fn(),
    takeOpenedChat: jest.fn((_owner, openedChat) => openedChat),
    chatOpenAsk: jest.fn(() => ({})),
    chatOpenRejected: jest.fn(),
    sendSystemMessage: jest.fn(),
    printMessages: jest.fn(),
    substituteParams: jest.fn(),
    default_avatar: '',
    addOneMessage: jest.fn(),
    clearChat: jest.fn(),
    Generate: jest.fn(),
    select_rm_info: {},
    setCharacterName: jest.fn(),
    setEditedMessageId: jest.fn(),
    is_send_press: false,
    resetChatState: jest.fn(),
    setSendButtonState: jest.fn(),
    system_message_types: {},
    online_status: '',
    talkativeness_default: 50,
    selectRightMenuWithAnimation: jest.fn(),
    dropLastMessage: jest.fn(),
    showSwipeButtons: jest.fn(),
    hideSwipeButtons: jest.fn(),
    updateChatMetadata: jest.fn(),
    characterAvatar: jest.fn(() => ({})),
    characterThumbnail: jest.fn(),
    setMenuType: jest.fn(),
    menu_type: '',
    select_selected_character: jest.fn(),
    cancelTtsPlay: jest.fn(),
    displayPastChats: jest.fn(),
    sendMessageAsUser: jest.fn(),
    getBiasStrings: jest.fn(),
    saveMetadata: jest.fn(),
    deactivateSendButtons: jest.fn(),
    activateSendButtons: jest.fn(),
    setCharacterSettingsOverrides: jest.fn(),
    system_avatar: '',
    setExternalAbortController: jest.fn(),
    baseChatReplace: jest.fn(),
    createLazyFields: jest.fn(),
    depth_prompt_depth_default: 0,
    loadItemizedPrompts: jest.fn(),
    animation_duration: 0,
    depth_prompt_role_default: '',
    shouldAutoContinue: jest.fn(),
    removeMessageElements: jest.fn(),
    ensureMessageMediaIsArray: jest.fn(),
}));

mock.module('../public/scripts/tags.js', () => ({
    groupEditorTagsUi: jest.fn(), selectGroupTags: jest.fn(), groupDraftTagIds: () => [], saveGroupDraftTags: jest.fn(),
    groupTagFilterUi: () => ({ tagAction: jest.fn(), moreTags: jest.fn(), visible: jest.fn() }),
    inlineTagView: () => [],
    createTagMapFromList: jest.fn(),
    applyTagsOnCharacterSelect: jest.fn(),
    applyTagsOnGroupSelect: jest.fn(),
    printTagFilters: jest.fn(),
    tag_filter_type: {},
    removeEntityTags: jest.fn(),
    tagsStore: {},
    cachedTagsForIds: () => [],
    compareTagsForSort: jest.fn(),
}));

mock.module('../public/scripts/character-field-editor.js', () => ({
    blockWhileFieldEditing: jest.fn(),
}));

mock.module('../public/scripts/character-list.js', () => ({
    createCharacterList: jest.fn(),
    getCharacters: jest.fn(),
    printCharactersDebounced: jest.fn(),
}));

mock.module('../public/scripts/chat-state.js', () => ({
    chat: [],
    chat_metadata: {},
}));

mock.module('../public/scripts/request-headers.js', () => ({
    getRequestHeaders: jest.fn(() => ({})),
}));

mock.module('../public/scripts/character-store.js', () => ({
    characters,
    charactersStore: charactersStoreMock,
    cacheCharacter: jest.fn(character => character),
    setCharacterId: jest.fn(),
    setOpenGroupId: jest.fn(),
}));

mock.module('../public/scripts/events.js', () => ({
    eventSource: { emit: jest.fn(), on: jest.fn() },
    event_types: {},
}));

mock.module('../public/scripts/chat-store.js', () => ({
    _setChatIntegrity: jest.fn(),
    takeFirstMessage: jest.fn(),
    takeSiblingPlace: jest.fn(message => message),
    updateMessage: jest.fn(),
}));

mock.module('../public/scripts/node-identity.js', () => ({
    cardGreetingOf: jest.fn(() => null),
    unstoredGreetingNodeId: jest.fn(),
    composedFirstMessageNodeId: jest.fn(),
    isProvisionalNodeId: jest.fn(() => false),
    isStoredNodeId: jest.fn(() => false),
}));

mock.module('../public/scripts/filters.js', () => ({
    FILTER_TYPES: { SEARCH: 'search', TAG: 'tag', FAV: 'fav', GROUP: 'group' },
    FILTER_STATES: {
        SELECTED: { key: 'SELECTED', class: 'selected' },
        EXCLUDED: { key: 'EXCLUDED', class: 'excluded' },
        UNDEFINED: { key: 'UNDEFINED', class: 'undefined' },
    },
    isFilterState: (a, b) => (typeof a === 'string' ? a : a?.key) === (typeof b === 'string' ? b : b?.key),
    FilterHelper: class {
        constructor() { this.filterData = {}; this.applyFiltersCalls = []; }
        getFilterData(type) { return this.filterData[type]; }
        setFilterData(type, value) { this.filterData[type] = value; }
        applyFilters(data, options) { this.applyFiltersCalls.push(options); return data; }
        clearFuzzySearchCaches() {}
    },
}));

mock.module('../public/scripts/world-links.js', () => ({ setChatWorld: jest.fn(), openWorld: jest.fn() }));
mock.module('../public/scripts/chats.js', () => ({
    groupMediaPreference: () => 'global', setGroupMediaPreference: jest.fn(),
    isExternalMediaAllowed: jest.fn(),
}));

mock.module('../public/scripts/popup.js', () => ({
    POPUP_TYPE: {},
    Popup: { show: { confirm: jest.fn() } },
    callGenericPopup: jest.fn(),
    adjustCrop: jest.fn(),
}));

mock.module('../public/scripts/i18n.js', () => ({
    t: (strings, ...values) => strings.reduce((acc, s, i) => acc + s + (values[i] ?? ''), ''),
}));

mock.module('../public/scripts/util/AccountStorage.js', () => ({
    accountStorage: { getItem: jest.fn(), setItem: jest.fn() },
}));

mock.module('../public/scripts/request-compression.js', () => ({
    compressRequest: jest.fn(),
}));

mock.module('../public/scripts/utils.js', () => ({
    shuffle: (arr) => arr,
    onlyUnique: (value, index, self) => self.indexOf(value) === index,
    debounce: (fn) => fn,
    cancelDebounce: jest.fn(),
    delay: jest.fn(),
    isDataURL: jest.fn(),
    createThumbnail: jest.fn(),
    extractAllWords: jest.fn(),
    saveBase64AsFile: jest.fn(),
    saveUserImage: jest.fn(),
    PAGINATION_TEMPLATE: '',
    getBase64Async: jest.fn(),
    resetScrollHeight: jest.fn(),
    initScrollHeight: jest.fn(),
    localizePagination: jest.fn(),
    waitUntilCondition: jest.fn(),
    uuidv4: jest.fn(),
}));

/** @type {typeof import('../public/scripts/group-chats.js').validateGroup} */
let validateGroup;
/** @type {typeof import('../public/scripts/group-chats.js').getGroupMembers} */
let getGroupMembers;
/** @type {typeof import('../public/scripts/group-chats.js').groupsStore} */
let groupsStore;
/** @type {typeof import('../public/scripts/group-chats.js').applyCachedGroupChanges} */
let applyCachedGroupChanges;

beforeAll(async () => {
    ({ validateGroup, getGroupMembers, groupsStore, applyCachedGroupChanges } =
        await import('../public/scripts/group-chats.js'));
});

beforeEach(() => {
    existsMock.mockReset();
    getManyMock.mockReset();
    getMock.mockReset();
    characters.length = 0;
    charactersById = new Map();
    global.toastr = { warning: jest.fn(), info: jest.fn(), success: jest.fn(), error: jest.fn() };
});

function addResidentCharacter(avatar, name = avatar) {
    const character = { avatar, name };
    characters.push(character);
    charactersById.set(avatar, character);
    return character;
}

describe('validateGroup()', () => {
    const SAVE_URL = '/api/groups/save-partial';
    const originalFetch = globalThis.fetch;

    beforeEach(() => {
        globalThis.fetch = jest.fn(async () => ({ ok: true, status: 200 }));
    });

    afterEach(() => {
        globalThis.fetch = originalFetch;
    });

    test('keeps members that resolve locally without calling exists()', async () => {
        addResidentCharacter('alice.png', 'Alice');
        const group = { id: 'g1', members: ['alice.png'], chats: ['c1'] };

        await validateGroup(group);

        expect(existsMock).not.toHaveBeenCalled();
        expect(group.members).toEqual(['alice.png']);
    });

    test('keeps and warns about a member exists() reports missing', async () => {
        existsMock.mockResolvedValue({ 'ghost.png': false });
        const group = { id: 'g1', members: ['ghost.png'], chats: [] };

        await validateGroup(group);

        expect(existsMock).toHaveBeenCalledWith(['ghost.png']);
        expect(group.members).toEqual(['ghost.png']);
        expect(globalThis.fetch).not.toHaveBeenCalledWith(SAVE_URL, expect.anything());
        expect(global.toastr.warning).toHaveBeenCalledWith(expect.stringContaining('ghost.png'), expect.anything(), expect.anything());
    });

    test('keeps a non-resident member that exists() reports existing', async () => {
        existsMock.mockResolvedValue({ 'notloaded.png': true });
        const group = { id: 'g1', members: ['notloaded.png'], chats: [] };

        await validateGroup(group);

        expect(group.members).toEqual(['notloaded.png']);
    });

    test('aborts member pruning when exists() throws', async () => {
        existsMock.mockRejectedValue(new Error('network down'));
        const group = { id: 'g1', members: ['maybe-ghost.png'], chats: [] };

        await validateGroup(group);

        expect(group.members).toEqual(['maybe-ghost.png']);
        expect(globalThis.fetch).not.toHaveBeenCalledWith(SAVE_URL, expect.anything());
    });

    test('aborts member pruning when exists() returns a partial response', async () => {
        existsMock.mockResolvedValue({ 'a.png': true });
        const group = { id: 'g1', members: ['a.png', 'b.png'], chats: [] };

        await validateGroup(group);

        expect(group.members).toEqual(['a.png', 'b.png']);
        expect(globalThis.fetch).not.toHaveBeenCalledWith(SAVE_URL, expect.anything());
    });

});

describe('getGroupMembers()', () => {
    test('returns an empty resolved/unresolved split for an unknown group', async () => {
        const result = await getGroupMembers('does-not-exist');
        expect(result).toEqual({ resolved: [], unresolved: [] });
    });

    test('resolves resident members locally, in member order, without calling the repository', async () => {
        addResidentCharacter('alice.png', 'Alice');
        addResidentCharacter('bob.png', 'Bob');
        groupsStore.create({ id: 'g2', members: ['bob.png', 'alice.png'] });

        const result = await getGroupMembers('g2');

        expect(result.unresolved).toEqual([]);
        expect(result.resolved.map(c => c.avatar)).toEqual(['bob.png', 'alice.png']);
        expect(getManyMock).not.toHaveBeenCalled();
    });

    test('returns an explicit unresolved list for non-resident members', async () => {
        addResidentCharacter('alice.png', 'Alice');
        getManyMock.mockResolvedValue(new Map());
        groupsStore.create({ id: 'g3', members: ['alice.png', 'missing.png'] });

        const result = await getGroupMembers('g3');

        expect(result.resolved.map(c => c.avatar)).toEqual(['alice.png']);
        expect(result.unresolved).toEqual(['missing.png']);
        expect(getManyMock).toHaveBeenCalledWith(['missing.png']);
    });

    test('resolves a valid non-resident member from the repository', async () => {
        const remote = { avatar: 'remote.png', name: 'Remote' };
        getManyMock.mockResolvedValue(new Map([['remote.png', remote]]));
        groupsStore.create({ id: 'g4', members: ['remote.png'] });

        const result = await getGroupMembers('g4');

        expect(result.resolved).toEqual([remote]);
        expect(result.unresolved).toEqual([]);
    });
});

describe('cached group sync', () => {
    const originalFetch = globalThis.fetch;
    /** @type {Map<string, object>} */
    let served;
    /** @type {[string, any][]} */
    let fetches;

    beforeEach(() => {
        for (const group of [...groupsStore.getAll()]) groupsStore.remove(group.id);
        served = new Map();
        fetches = [];
        globalThis.fetch = jest.fn(async (url, options) => {
            const body = JSON.parse(options.body);
            fetches.push([url, body]);
            if (url === '/api/groups/batch') {
                return { ok: true, status: 200, json: async () => body.ids.filter(id => served.has(id)).map(id => structuredClone(served.get(id))) };
            }
            return { ok: true, status: 200, json: async () => ({ ok: true }) };
        });
    });

    afterEach(() => {
        globalThis.fetch = originalFetch;
    });

    test('updates changed cached groups and fetches only cached ones', async () => {
        groupsStore.create({ id: 'g1', name: 'Old', members: ['a.png'], disabled_members: [], avatar_thumbnail_still: 's.webp' });
        groupsStore.create({ id: 'g2', name: 'Kept', members: [], disabled_members: [] });
        const cachedGroup = groupsStore.get('g1');
        served.set('g1', { id: 'g1', name: 'New', members: ['a.png'], disabled_members: [] });
        const changes = [];
        const stop = groupsStore.onChange(change => changes.push([change.op, change.id, change.patch]));

        await applyCachedGroupChanges(new Set(['g1', 'unheld']), new Set(['other']));
        stop();

        expect(fetches).toEqual([['/api/groups/batch', { ids: ['g1'] }]]);
        expect(groupsStore.get('g1')).toBe(cachedGroup);
        expect(cachedGroup).toEqual({ id: 'g1', name: 'New', members: ['a.png'], disabled_members: [] });
        expect(changes).toEqual([['updated', 'g1', { name: 'New' }]]);
        expect(groupsStore.get('g2')).toEqual({ id: 'g2', name: 'Kept', members: [], disabled_members: [] });
    });

    test('drops a cached group that was deleted or missing', async () => {
        groupsStore.create({ id: 'g1', members: [], disabled_members: [] });
        groupsStore.create({ id: 'g2', members: [], disabled_members: [] });

        await applyCachedGroupChanges(new Set(['g2']), new Set(['g1']));

        expect(groupsStore.has('g1')).toBe(false);
        expect(groupsStore.has('g2')).toBe(false);
    });

    test('fetches nothing when no cached group changed', async () => {
        groupsStore.create({ id: 'g1', members: [], disabled_members: [] });

        const cachedGroup = groupsStore.get('g1');
        await applyCachedGroupChanges(new Set(['unheld']), new Set(['other']));
        expect(fetches).toEqual([]);
        expect(groupsStore.get('g1')).toBe(cachedGroup);
    });
});
