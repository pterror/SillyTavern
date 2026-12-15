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

/** @type {{avatar: string, name: string}[]} */
const characters = [];
/** @type {Map<string, {avatar: string, name: string}>} */
let charactersById;

const charactersStoreMock = {
    get: (id) => charactersById.get(id),
    has: (id) => charactersById.has(id),
    onChange: () => () => {},
};

mock.module('../public/scripts/new-ui-page.js', () => ({ newUiStarted: () => false, newUi: jest.fn(), onceStarted: () => () => {} }));

mock.module('../public/lib.js', () => ({ Fuse: class {} }));
mock.module('../public/scripts/text-box-editor.js', () => ({ textBox: jest.fn() }));

/** The character list's sort, which the group candidates follow. */
const listSort = { field: 'name', order: 'asc', rule: null };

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

mock.module('../public/scripts/random-sort.js', () => ({
    getRandomSortSeed: jest.fn(() => 42),
    compareByRandomSeed: () => 0,
}));


class CharacterQueryError extends Error {
    constructor(message, { status, reason } = {}) {
        super(message);
        this.name = 'CharacterQueryError';
        this.status = status;
        this.reason = reason;
    }
}

mock.module('../public/scripts/character-repository.js', () => ({
    characterRepository: {
        exists: existsMock,
        getMany: getManyMock,
    },
    buildCharacterQuery: ({ sortField, sortOrder = 'asc', randomSeed } = {}) => {
        const filter = {};
        let sort;
        if (sortField === 'random') sort = { field: 'random', order: sortOrder, seed: randomSeed };
        else if (sortField) sort = { field: sortField, order: sortOrder };
        return { filter, sort };
    },
    isServerQueryableSort: (sortField) => sortField !== 'search',
    CharacterQueryError,
    isInvalidSortFieldError: (error) => error instanceof CharacterQueryError && error.reason === 'invalid-sort-field',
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
    groupTagFilterUi: jest.fn(),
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
    getCharacters: jest.fn(),
    getCharacterListSort: () => listSort,
    printCharactersDebounced: jest.fn(),
    showCharacterSyncFailedToast: jest.fn(),
    SYNC_REQUEST_TIMEOUT_MS: 60000,
    queryWithSortFallback: async (filter, sort, request) => ({ sort, result: await request(sort) }),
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
    FILTER_TYPES: { SEARCH: 'search', TAG: 'tag', FOLDER: 'folder', FAV: 'fav', GROUP: 'group' },
    FILTER_STATES: { SELECTED: { key: 'SELECTED' }, EXCLUDED: { key: 'EXCLUDED' }, UNDEFINED: { key: 'UNDEFINED' } },
    isFilterState: () => false,
    FilterHelper: class {
        constructor() { this.filterData = {}; }
        getFilterData(type) { return this.filterData[type]; }
        setFilterData(type, value) { this.filterData[type] = value; }
        applyFilters(data) { return data; }
        clearFuzzySearchCaches() {}
    },
}));

const leftDraft = [{ group_id: 'g-leave', owner: { root: true }, text: 'typed', changes: [], tab: 't' }];
const chatBoxLeftMock = jest.fn();
mock.module('../public/scripts/chat-box.js', () => ({
    arriveChatBox: jest.fn(),
    chatBoxLeft: chatBoxLeftMock,
    openingChatBox: jest.fn(() => leftDraft),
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

/** @type {typeof import('../public/scripts/group-chats.js')} */
let groupChats;

beforeAll(async () => {
    groupChats = await import('../public/scripts/group-chats.js');
});

const originalFetch = globalThis.fetch;

/**
 * @param {Record<string, number>} statusByUrl
 */
function fakeFetch(statusByUrl) {
    globalThis.fetch = jest.fn(async (url) => {
        const status = statusByUrl[url] ?? 200;
        return { ok: status < 400, status, json: async () => (status < 400 ? { chat_id: 'new-chat', chats: ['new-chat'] } : { error: 'failed' }) };
    });
}

beforeEach(() => {
    existsMock.mockReset();
    characters.length = 0;
    charactersById = new Map();
    global.toastr = { warning: jest.fn(), info: jest.fn(), success: jest.fn(), error: jest.fn() };
});

afterEach(() => {
    globalThis.fetch = originalFetch;
});

describe('failed group writes', () => {
    test('shows an error toast from createNewGroupChat()', async () => {
        groupChats.groupsStore.create({ id: 'g-new-chat', members: [] });
        fakeFetch({ '/api/chats/new': 500 });

        await groupChats.createNewGroupChat('g-new-chat');

        expect(global.toastr.error).toHaveBeenCalledTimes(1);
    });
});


