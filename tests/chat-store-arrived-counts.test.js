import { describe, test, expect, jest, beforeEach } from '@jest/globals';

const KEY = 'tokenizer-a';

jest.unstable_mockModule('../public/script.js', () => ({
    getCurrentCharacter: jest.fn(() => null),
    isStoredNodeId: (/** @type {unknown} */ id) => typeof id === 'string' && id.startsWith('n'),
    isProvisionalNodeId: () => false,
    unstoredGreetingNodeId: jest.fn(),
    composedFirstMessageNodeId: jest.fn(),
    redisplayChat: jest.fn(async () => {}),
    refreshSwipeButtons: jest.fn(),
    showMessageCount: jest.fn(),
    updateMessageBlock: jest.fn(),
    updateViewMessageIds: jest.fn(),
    _messageSnapshots: new Map(),
    markStoredAs: jest.fn(),
    isAsStored: () => false,
    forgetStored: jest.fn(),
    isReplyGenerating: () => false,
    addOneMessage: jest.fn(),
    chatElement: { children: () => ({ filter: () => ({ length: 1 }) }) },
    reloadCurrentChat: jest.fn(async () => {}),
}));
jest.unstable_mockModule('../public/scripts/events.js', () => ({ eventSource: { on: jest.fn(), emit: jest.fn(async () => {}) }, event_types: {} }));
jest.unstable_mockModule('../public/scripts/first-message-view.js', () => ({ firstMessageView: jest.fn() }));
jest.unstable_mockModule('../public/scripts/request-headers.js', () => ({ getRequestHeaders: () => ({}) }));
jest.unstable_mockModule('../public/scripts/RossAscends-mods.js', () => ({ getMessageTimeStamp: () => '' }));
jest.unstable_mockModule('../public/scripts/group-chats.js', () => ({ selected_group: null }));
jest.unstable_mockModule('../public/scripts/i18n.js', () => ({ t: (/** @type {TemplateStringsArray} */ s) => s.join('') }));
jest.unstable_mockModule('../public/scripts/utils.js', () => ({ uuidv4: () => 'uuid' }));
jest.unstable_mockModule('../public/scripts/stored-report.js', () => ({ setStoredAdopter: jest.fn() }));
jest.unstable_mockModule('../public/scripts/edit-drops.js', () => ({ askToDrop: jest.fn(), confirmOf: jest.fn(), hasDrops: () => false, warnDropped: jest.fn() }));
jest.unstable_mockModule('../public/scripts/itemized-prompts.js', () => ({ ITEMIZED_PROMPT_FLAG: 'itemized' }));
jest.unstable_mockModule('../public/scripts/chat-box.js', () => ({ arriveChatBox: jest.fn(), chatBoxFollowCut: jest.fn() }));
jest.unstable_mockModule('../public/scripts/chat-links.js', () => ({ takeChatLinks: jest.fn() }));
jest.unstable_mockModule('../public/scripts/macro-values.js', () => ({ takeMacroValues: jest.fn() }));

const { chat } = await import('../public/scripts/chat-state.js');
const { tokenCountTextHash } = await import('../public/scripts/token-count-text.js');
const { showLine, showLineFrom, takePushedMessageCounts } = await import('../public/scripts/chat-store.js');

/**
 * @param {string} nodeId
 * @param {string} mes
 * @param {Record<string, any>} [extra]
 */
const sent = (nodeId, mes, extra = { token_count_waiting: KEY }) => ({ node_id: nodeId, mes, extra, sibling_index: 1, sibling_count: 2 });

/**
 * @param {string} nodeId
 * @param {string} mes
 * @param {{ key?: string, count?: number }} [options]
 */
const pushed = (nodeId, mes, { key = KEY, count = 2 } = {}) => [{ node_id: nodeId, hash: tokenCountTextHash({}, mes), key, count }];

const countOf = (/** @type {number} */ mesId) => chat[mesId].extra?.token_count;

/** @type {Record<string, any>} */
let above;

beforeEach(() => {
    above = { node_id: 'n-above', mes: 'Hello.', extra: { token_count: 3, token_count_hash: tokenCountTextHash({}, 'Hello.'), token_count_key: KEY } };
    chat.splice(0, chat.length, above);
});

describe('a message an answer sends takes the count of its text whichever came first', () => {
    test('the count pushed before the answer, taken by the message the page showed, stays', () => {
        chat.push({ node_id: 'n1', mes: 'Far.', extra: { token_count_waiting: KEY } });
        takePushedMessageCounts(pushed('n1', 'Far.'));
        expect(countOf(1)).toBe(2);

        showLine([above, sent('n1', 'Far.')]);
        expect(countOf(1)).toBe(2);
        expect(chat[1].extra.token_count_waiting).toBeUndefined();
    });

    test('the count pushed before the answer, for a message the page didn\'t show yet, is taken by it', () => {
        chat.push({ node_id: 'n-other', mes: 'Near.', extra: {} });
        takePushedMessageCounts(pushed('n2', 'Far.'));

        showLine([above, sent('n2', 'Far.')]);
        expect(countOf(1)).toBe(2);
    });

    test('the count pushed after the answer is taken', () => {
        chat.push({ node_id: 'n-other', mes: 'Near.', extra: {} });
        showLine([above, sent('n3', 'Far.')]);
        expect(countOf(1)).toBeUndefined();
        expect(chat[1].extra.token_count_waiting).toBe(KEY);

        takePushedMessageCounts(pushed('n3', 'Far.'));
        expect(countOf(1)).toBe(2);
    });

    test('a count of another text or tokenizer than the answer waits for isn\'t taken', () => {
        chat.push({ node_id: 'n4', mes: 'Far.', extra: { token_count_waiting: true } });
        takePushedMessageCounts(pushed('n4', 'Far.'));
        expect(countOf(1)).toBe(2);
        takePushedMessageCounts(pushed('n5', 'Farther.', { key: 'tokenizer-b' }));

        showLine([above, sent('n4', 'Far away.')]);
        expect(countOf(1)).toBeUndefined();
        showLine([above, sent('n4', 'Far.', { token_count_waiting: 'tokenizer-b' })]);
        expect(countOf(1)).toBeUndefined();
        showLine([above, sent('n5', 'Farther.')]);
        expect(countOf(1)).toBeUndefined();
    });

    test('a count the answer carries is the one shown', () => {
        chat.push({ node_id: 'n6', mes: 'Far.', extra: { token_count: 9, token_count_hash: tokenCountTextHash({}, 'Far.'), token_count_key: 'tokenizer-b' } });
        showLine([above, sent('n6', 'Far.', { token_count: 2, token_count_hash: tokenCountTextHash({}, 'Far.'), token_count_key: KEY })]);
        expect(countOf(1)).toBe(2);
    });

    test('a line shown from a message down keeps the same rule, in both orders', () => {
        chat.push({ node_id: 'n7', mes: 'Far.', extra: { token_count_waiting: KEY } });
        takePushedMessageCounts(pushed('n7', 'Far.'));
        showLineFrom(1, [sent('n7', 'Far.')]);
        expect(countOf(1)).toBe(2);

        showLineFrom(1, [sent('n8', 'Far.')]);
        expect(countOf(1)).toBeUndefined();
        takePushedMessageCounts(pushed('n8', 'Far.'));
        expect(countOf(1)).toBe(2);
    });
});
