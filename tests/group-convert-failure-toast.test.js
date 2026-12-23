import { test, expect, jest, beforeEach, beforeAll, mock } from 'bun:test';

global.toastr = { warning: jest.fn(), error: jest.fn(), info: jest.fn(), success: jest.fn() };

const chatState = await import('../public/scripts/chat-state.js');
const openCharacterChatMock = jest.fn(async () => {});
const openGroupChatMock = jest.fn(async () => {});
const saveChatMock = jest.fn(async ({ chatName, unique = false } = {}) => {
    if (!unique) return chatName;
    const response = await fetch('/api/characters/chats', { method: 'POST', headers: {}, body: '{}' });
    let existing = [];
    if (response.ok) {
        const data = await response.json();
        if (Array.isArray(data)) existing = data.map(x => x.file_name.replace('.jsonl', ''));
    }
    for (let i = 1; ; i++) {
        const candidate = `${chatName} - Branch #${i}`;
        if (!existing.includes(candidate)) return candidate;
    }
});
const getCurrentCharacterMock = jest.fn(() => ({ avatar: 'char.png', name: 'Char', chat: 'current-chat' }));
const getCurrentChatDetailsMock = jest.fn(() => ({ sessionName: 'current-chat' }));
const groupsStoreMock = { get: jest.fn() };
const updateMessageMock = jest.fn((mesId, updates) => {
    const old = chatState.chat[mesId];
    if (!old) return old;
    const result = { ...old, ...updates };
    chatState.chat[mesId] = result;
    return result;
});
const ensureFirstMessageRowMock = jest.fn(async () => null);
const switchToNodeMock = jest.fn(async () => false);
const isStoredNodeIdMock = jest.fn((nodeId) => typeof nodeId === 'string' && nodeId.length > 0 && !nodeId.startsWith('card:'));

function setChat(messages) {
    chatState.chat.length = 0;
    chatState.chat.push(...messages);
}

function setChatMetadata(metadata) {
    for (const key of Object.keys(chatState.chat_metadata)) {
        delete chatState.chat_metadata[key];
    }
    Object.assign(chatState.chat_metadata, metadata);
}

mock.module('../public/script.js', () => ({
    showMoreMessages: async () => {},
    nameChatListRow: jest.fn(async () => ({ ok: true, reason: null })),
    getCurrentCharacter: getCurrentCharacterMock,
    getSelectionState: jest.fn(() => ({ type: 'character' })),
    saveChat: saveChatMock,
    system_message_types: {},
    openChatAt: openCharacterChatMock,
    openChatOwner: jest.fn(() => ({ avatar_url: 'char.png' })),
    showOpenedCharacterChat: jest.fn(async () => {}),
    getRequestHeaders: jest.fn(() => ({})),
    characterAvatar: jest.fn(() => ({})),
    characterThumbnail: jest.fn(),
    saveChatConditional: jest.fn(),
    saveItemizedPrompts: jest.fn(),
    setActiveGroup: jest.fn(),
    getCurrentChatDetails: getCurrentChatDetailsMock,
    getChatLabelBase: () => 'current-chat',
    selectCharacterByAvatar: jest.fn(),
    updateMessage: updateMessageMock,
    ensureFirstMessageRow: ensureFirstMessageRowMock,
    switchToNode: switchToNodeMock,
    isStoredNodeId: isStoredNodeIdMock,
    isProvisionalNodeId: jest.fn((nodeId) => typeof nodeId === 'string' && nodeId.startsWith('card:')),
    takeOpenedChat: jest.fn((_owner, openedChat) => openedChat),
    chatOpenAsk: jest.fn(() => ({})),
    chatOpenRejected: jest.fn(),
    adoptStored: jest.fn(),
    firstMessageForRequest: jest.fn(() => null),
    messageIdOf: jest.fn(),
    updateMessageBookmarkButton: jest.fn(),
}));

mock.module('../public/scripts/chat-store.js', () => ({
    siblingsOf: jest.fn(() => ({ index: 0, count: 2 })),
}));

mock.module('../public/scripts/node-navigation.js', () => ({
    siblingNodeIdAt: jest.fn(async () => null),
}));

mock.module('../public/scripts/RossAscends-mods.js', () => ({
    humanizedDateTime: jest.fn(() => '2026-01-01'),
}));

mock.module('../public/scripts/character-list.js', () => ({
    getCharacters: jest.fn(),
}));

mock.module('../public/scripts/group-chats.js', () => ({
    DEFAULT_AUTO_MODE_DELAY: 5,
    group_activation_strategy: {},
    group_generation_mode: {},
    groups: [],
    groupsStore: groupsStoreMock,
    openGroupById: jest.fn(),
    showOpenedGroupChat: openGroupChatMock,
    saveGroupBookmarkChat: jest.fn(),
    selected_group: null,
}));

mock.module('../public/scripts/action-loader.js', () => ({
    loader: {
        show: jest.fn(() => ({ hide: jest.fn(async () => {}) })),
        ToastMode: { STATIC: 'static' },
    },
}));

mock.module('../public/scripts/popup.js', () => ({
    Popup: { show: { input: jest.fn(), text: jest.fn(), confirm: jest.fn(async () => true) } },
}));

mock.module('../public/scripts/tags.js', () => ({
    characterTagIds: () => [],
    saveGroupDraftTags: jest.fn(),
}));

mock.module('../public/scripts/name-dialog.js', () => ({
    askName: jest.fn(async () => false),
    nameRefusal: jest.fn(),
    refusalOf: jest.fn(async () => null),
}));

mock.module('../public/scripts/request-compression.js', () => ({
    compressRequest: jest.fn(async req => req),
}));

mock.module('../public/scripts/i18n.js', () => ({
    t: (strings, ...values) => strings.reduce((acc, s, i) => acc + s + (values[i] ?? ''), ''),
}));

mock.module('../public/scripts/utils.js', () => ({
    getUniqueName: (baseName, exists, { nameBuilder = null, maxTries = 1000, startIndex = 0 } = {}) => {
        const build = nameBuilder ?? ((name, i) => (i === 0 ? name : `${name} (${i})`));
        for (let i = startIndex; i < maxTries + startIndex; i++) {
            const candidate = build(baseName, i);
            if (!exists(candidate)) return candidate;
        }
        return null;
    },
    isTrueBoolean: jest.fn(),
    uuidv4: () => 'test-uuid',
}));

/** @type {typeof import('../public/scripts/bookmarks.js')} */
let bookmarks;

beforeAll(async () => {
    bookmarks = await import('../public/scripts/bookmarks.js');
});

beforeEach(() => {
    setChat([]);
    setChatMetadata({});
    getCurrentCharacterMock.mockReturnValue({ avatar: 'char.png', name: 'Char', chat: 'current-chat' });
    global.toastr.error.mockClear();
});

test('shows an error toast when convertSoloToGroupChat() fails to create the group', async () => {
    global.fetch = jest.fn(async () => ({ ok: false, status: 500, json: async () => ({ error: 'failed' }) }));

    await bookmarks.convertSoloToGroupChat();

    expect(global.fetch).toHaveBeenCalledWith('/api/groups/create', expect.anything());
    expect(global.toastr.error).toHaveBeenCalledTimes(1);
});
