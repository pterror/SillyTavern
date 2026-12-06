import { getCurrentCharacter, isStoredNodeId, isProvisionalNodeId, unstoredGreetingNodeId, composedFirstMessageNodeId, redisplayChat, refreshSwipeButtons, showMessageCount, updateMessageBlock, updateViewMessageIds, _messageSnapshots, markStoredAs, isAsStored, forgetStored, isReplyGenerating, addOneMessage, chatElement, reloadCurrentChat } from '../script.js';
import { eventSource, event_types } from './events.js';
import { firstMessageView } from './first-message-view.js';
import { chat, chat_metadata } from './chat-state.js';
import { getRequestHeaders } from './request-headers.js';
import { getMessageTimeStamp } from './RossAscends-mods.js';
import { selected_group } from './group-chats.js';
import { t } from './i18n.js';
import { uuidv4 } from './utils.js';
import { setStoredAdopter } from './stored-report.js';
import { askToDrop, confirmOf, hasDrops, warnDropped } from './edit-drops.js';
import { ITEMIZED_PROMPT_FLAG } from './itemized-prompts.js';
import { tokenCountTextHash } from './token-count-text.js';
import { arriveChatBox, chatBoxFollowCut } from './chat-box.js';
import { takeChatLinks } from './chat-links.js';
import { takeMacroValues } from './macro-values.js';
import { carrySiblingPlace, isDraftSibling, setSiblingPlace, siblingsOf, takeSiblingPlace } from './sibling-places.js';

export { isDraftSibling, siblingsOf, takeSiblingPlace };

/**
 * @param {number} i
 * @returns {ChatMessage|undefined}
 */
function _chatAt(i) {
    return chat[i];
}

/**
 * @template T
 * @param {T} obj
 * @returns {T}
 */
export function deepFreeze(obj) {
    if (obj === null || typeof obj !== 'object') return obj;
    if (Object.isFrozen(obj)) return obj;
    Object.freeze(obj);
    for (const val of Object.values(obj)) {
        if (val !== null && typeof val === 'object') {
            deepFreeze(val);
        }
    }
    return obj;
}

/** @type {WeakMap<object, string>} */
const _storeRefs = new WeakMap();

/**
 * @param {object} message
 * @param {string} ref
 */
export function setStoreRef(message, ref) {
    _storeRefs.set(message, ref);
}

/**
 * @param {object|null|undefined} message
 * @returns {string|undefined}
 */
export function storeRefOf(message) {
    return message ? _storeRefs.get(message) : undefined;
}

/**
 * @param {number} mesId
 * @param {import('./sibling-places.js').SiblingPlace} place
 */
export function placeAmongSiblings(mesId, place) {
    const message = _chatAt(mesId);
    if (message) setSiblingPlace(message, place);
}

/**
 * @param {ChatMessage} from
 * @param {ChatMessage} to
 */
function _carryStoreRef(from, to) {
    const ref = _storeRefs.get(from);
    if (ref !== undefined) _storeRefs.set(to, ref);
    carrySiblingPlace(from, to);
}

/** @type {(ref: string) => void} */
let _sendStoredListener = () => {};

/**
 * @param {(ref: string) => void} listener
 */
export function setSendStoredListener(listener) {
    _sendStoredListener = listener;
}

/** @type {(entry: { ref: string, node_id: string, integrity: string|null, notSaved?: true, state?: ChatMetadata }) => void} */
let _metadataStoredListener = () => {};

const _firstMessageMetadataRefs = new Set();

/**
 * @param {(entry: { ref: string, node_id: string, integrity: string|null, notSaved?: true, state?: ChatMetadata }) => void} listener
 */
export function setMetadataStoredListener(listener) {
    _metadataStoredListener = listener;
}

/**
 * @param {unknown} stored
 */
export function adoptStored(stored) {
    if (!Array.isArray(stored)) return;
    for (const entry of stored) {
        if (typeof entry?.ref !== 'string') continue;
        if (entry.first_message_state && firstMessageOwnerOf(entry)) {
            void takeFirstMessage(firstMessageOwnerOf(entry), entry.first_message_state);
            continue;
        }
        if (entry.metadata_not_saved === true) {
            _firstMessageMetadataRefs.delete(entry.ref);
            const state = entry.state && typeof entry.state === 'object' ? entry.state : undefined;
            _metadataStoredListener({ ref: entry.ref, node_id: typeof entry.node_id === 'string' ? entry.node_id : '', integrity: null, notSaved: true, state });
            continue;
        }
        if ('integrity' in entry) {
            if (_firstMessageMetadataRefs.delete(entry.ref)) {
                chat_metadata.integrity = typeof entry.integrity === 'string' ? entry.integrity : undefined;
                continue;
            }
            _metadataStoredListener({ ref: entry.ref, node_id: typeof entry.node_id === 'string' ? entry.node_id : '', integrity: typeof entry.integrity === 'string' ? entry.integrity : null });
            continue;
        }
        if (!isStoredNodeId(entry.node_id)) continue;
        _sendStoredListener(entry.ref);
        for (let i = chat.length - 1; i >= 0; i--) {
            if (_storeRefs.get(chat[i]) !== entry.ref) continue;
            if (isProvisionalNodeId(chat[i].node_id)) {
                _adoptFirstMessageRow(i, entry.node_id, _firstMessagesSent.get(entry.ref));
                _firstMessagesSent.delete(entry.ref);
            } else {
                if (chat[i].node_id !== entry.node_id) updateMessage(i, { node_id: entry.node_id });
                _markMessageSaved(i, entry.node_id);
            }
            _waitForCounts([i]);
            break;
        }
        if (entry.authorship && typeof entry.authorship === 'object') takeAuthorship({ [entry.node_id]: entry.authorship });
    }
}

/**
 * @param {number} mesId
 * @param {string} realId
 * @param {ChatMessage} [sent] the message as its opening request sent it; what the page changed since is not stored yet
 */
function _adoptFirstMessageRow(mesId, realId, sent) {
    const current = chat[mesId];
    const provisional = current.node_id;
    updateMessage(mesId, { node_id: realId });
    forgetStored([provisional]);
    const adopted = /** @type {Record<string, unknown>} */ (chat[mesId]);
    markStoredAs(realId, sent === undefined ? adopted : { ...sent, ...Object.fromEntries(TREE_POSITION_KEYS.filter(key => key in adopted).map(key => [key, adopted[key]])) });
    if (mesId === 0 && (selected_group == null || selected_group === '')) _setChatIntegrity(null);
}

setStoredAdopter(adoptStored);

/**
 * @param {number} mesId
 * @param {Partial<ChatMessage>} updates
 * @returns {ChatMessage|undefined}
 */
export function updateMessage(mesId, updates) {
    const old = _chatAt(mesId);
    if (!old) return old;
    const result = { ...old, ...updates };
    _carryStoreRef(old, result);
    chat[mesId] = result;
    return result;
}

/** @typedef {(nodeId: unknown, extra: Record<string, any>, text: string) => Record<string, any> | null} CountChange */

/**
 * @param {CountChange} change the message's or alternative's new extra; null leaves it
 * @param {number[]} [mesIds] all when not given
 */
function _changeCounts(change, mesIds) {
    for (const mesId of mesIds ?? chat.keys()) {
        const old = _chatAt(mesId);
        if (!old) continue;
        /** @type {Partial<ChatMessage>} */
        const updates = {};
        const own = change(old.node_id, old.extra ?? {}, old.mes);
        if (own) updates.extra = own;
        if (!Object.keys(updates).length) continue;
        const wasClean = isAsStored(old);
        const updated = updateMessage(mesId, updates);
        if (wasClean && updated && typeof old.node_id === 'string') markStoredAs(old.node_id, updated);
        if (updated) showMessageCount(mesId, updated);
    }
}

/**
 * @param {Record<string, any>} message a message or alternative as the page holds it
 * @param {Record<string, unknown>} authorship as the store recorded it
 * @returns {Record<string, any> | null} it with who wrote its text as recorded; null when it has that already
 */
function withAuthorship(message, authorship) {
    const extra = { ...(message.extra && typeof message.extra === 'object' ? message.extra : {}) };
    if ('generated' in authorship) extra.generated = authorship.generated;
    else delete extra.generated;
    /** @type {Record<string, any>} */
    const next = { ...message, extra };
    if (typeof authorship.persona === 'string') next.persona = authorship.persona;
    else delete next.persona;
    const same = JSON.stringify([message.persona, message.extra?.generated]) === JSON.stringify([next.persona, extra.generated]);
    return same ? null : next;
}

/**
 * Takes who wrote the texts of messages a write stored, as the store recorded it: the persona and which text a model
 * wrote (`text-authorship.js`). The page's copies are drawn by it again.
 * @param {unknown} authorship by node
 */
function takeAuthorship(authorship) {
    if (!authorship || typeof authorship !== 'object' || Array.isArray(authorship)) return;
    const byNode = /** @type {Record<string, unknown>} */ (authorship);
    for (const mesId of chat.keys()) {
        const old = _chatAt(mesId);
        if (!old) continue;
        const of = (/** @type {unknown} */ nodeId) => {
            const each = typeof nodeId === 'string' ? byNode[nodeId] : undefined;
            return each && typeof each === 'object' ? /** @type {Record<string, unknown>} */ (each) : null;
        };
        const own = of(old.node_id);
        /** @type {Record<string, any>} */
        const updates = own ? withAuthorship(old, own) ?? {} : {};
        if (!Object.keys(updates).length) continue;
        const wasClean = isAsStored(old);
        const updated = updateMessage(mesId, updates);
        if (wasClean && updated && typeof old.node_id === 'string') markStoredAs(old.node_id, updated);
        if (updated) updateMessageBlock(mesId, updated);
    }
}

/**
 * @param {Record<string, any>|undefined} extra
 * @param {unknown} text
 * @returns {boolean} whether the count it holds is the count of this text
 */
export function hasCountOf(extra, text) {
    return typeof extra?.token_count === 'number' && extra.token_count_hash === tokenCountTextHash(extra, text);
}

/**
 * @param {Record<string, any>} extra
 * @param {{ count: number, hash: number, key?: string }} counted
 */
function _withTokenCount(extra, { count, hash, key }) {
    const next = { ...extra, token_count: count, token_count_hash: hash, ...(typeof key === 'string' ? { token_count_key: key } : {}) };
    if (typeof key !== 'string') delete next.token_count_key;
    delete next.token_count_waiting;
    return next;
}

/**
 * @param {Record<string, any>} extra
 * @param {string} key
 */
function _waiting(extra, key) {
    const next = { ...extra, token_count_waiting: key };
    delete next.token_count;
    delete next.token_count_hash;
    delete next.token_count_key;
    return next;
}

/**
 * @param {unknown} records counts or waits for counts, by node, as an answer carries them
 */
export function takeMessageCounts(records) {
    if (!records || typeof records !== 'object') return;
    const byNode = /** @type {Record<string, any>} */ (records);
    _changeCounts((nodeId, extra, text) => {
        const record = typeof nodeId === 'string' && Object.hasOwn(byNode, nodeId) ? byNode[nodeId] : null;
        if (!record || typeof record !== 'object') return null;
        if (typeof record.count === 'number') return record.hash === tokenCountTextHash(extra, text) ? _withTokenCount(extra, record) : null;
        if (typeof record.waiting !== 'string') return null;
        const arrived = hasCountOf(extra, text) && extra.token_count_key === record.waiting;
        return arrived || extra.token_count_waiting === record.waiting ? null : _waiting(extra, record.waiting);
    });
    claimPushedCounts();
}

const UNCLAIMED_COUNTS_MAX = 1000;
/** @type {Map<string, { node_id: string, hash: number, key: string, count: number }>} */
const _unclaimedCounts = new Map();

/**
 * A push can come before the answer that tells the page which node it is for: it waits here until a message
 * waits for it.
 * @param {unknown} pushed counts the server pushes, each for a node's text as one tokenizer counted it
 */
export function takePushedMessageCounts(pushed) {
    if (!Array.isArray(pushed)) return;
    for (const push of pushed) {
        if (typeof push?.node_id !== 'string' || typeof push.count !== 'number') continue;
        _unclaimedCounts.delete(push.node_id);
        _unclaimedCounts.set(push.node_id, push);
    }
    while (_unclaimedCounts.size > UNCLAIMED_COUNTS_MAX) _unclaimedCounts.delete(/** @type {string} */ (_unclaimedCounts.keys().next().value));
    claimPushedCounts();
}

/**
 * @param {Record<string, any>} extra
 * @param {unknown} text
 * @param {{ count: number, hash: number, key?: string } | undefined} counted
 * @returns {boolean} whether `counted` is the count `extra` waits for: of this text, by the tokenizer it waits on
 */
function _isCountWaitedFor(extra, text, counted) {
    const waiting = extra.token_count_waiting;
    return counted !== undefined && (waiting === true || (typeof waiting === 'string' && waiting === counted.key)) && counted.hash === tokenCountTextHash(extra, text);
}

export function claimPushedCounts() {
    if (!_unclaimedCounts.size) return;
    _changeCounts((nodeId, extra, text) => {
        const push = typeof nodeId === 'string' ? _unclaimedCounts.get(nodeId) : undefined;
        if (!push || !_isCountWaitedFor(extra, text, push)) return null;
        _unclaimedCounts.delete(push.node_id);
        return _withTokenCount(extra, push);
    });
}

/**
 * A message the server sent, to replace the page's copy `held`, with the count it waits for when that count came
 * before it: held by `held`, or pushed and not yet claimed. Only a count of the same node, text and tokenizer is taken.
 * @param {Record<string, any>} sent
 * @param {Record<string, any> | undefined} held
 * @returns {Record<string, any>}
 */
function _withArrivedCount(sent, held) {
    const extra = sent.extra ?? {};
    if (typeof sent.node_id !== 'string' || !extra.token_count_waiting) return sent;
    const heldExtra = held?.node_id === sent.node_id ? held.extra : undefined;
    const heldCount = typeof heldExtra?.token_count === 'number'
        ? { count: heldExtra.token_count, hash: heldExtra.token_count_hash, ...(typeof heldExtra.token_count_key === 'string' ? { key: heldExtra.token_count_key } : {}) }
        : undefined;
    const pushed = _unclaimedCounts.get(sent.node_id);
    const counted = [heldCount, pushed].find(c => _isCountWaitedFor(extra, sent.mes, c));
    if (counted === undefined) return sent;
    if (counted === pushed) _unclaimedCounts.delete(sent.node_id);
    return { ...sent, extra: _withTokenCount(extra, counted) };
}

/**
 * @param {Record<string, any>[]} messages the server sent, to replace those the page shows from `from` down
 * @param {number} from
 * @returns {Record<string, any>[]} them with the counts that came before them (`_withArrivedCount`)
 */
function _withArrivedCounts(messages, from) {
    const held = new Map(chat.slice(from).map(m => [m.node_id, m]));
    return messages.map(m => _withArrivedCount(m, held.get(m.node_id)));
}

/**
 * @param {number[]} mesIds
 */
function _waitForCounts(mesIds) {
    const nodes = new Set(mesIds.map(mesId => _chatAt(mesId)?.node_id));
    _changeCounts((nodeId, extra, text) => (nodes.has(nodeId) && extra.token_count_waiting !== true && !hasCountOf(extra, text) ? { ...extra, token_count_waiting: true } : null), mesIds);
    claimPushedCounts();
}

/**
 * @param {number[]} mesIds
 * @param {{ failed?: boolean }} [options] failed: the text shown is not stored, so no count is coming for it
 */
function _stopWaitingHere(mesIds, { failed = false } = {}) {
    _changeCounts((_nodeId, extra) => {
        if (extra.token_count_waiting !== true && !(failed && extra.token_count_waiting)) return null;
        const next = { ...extra };
        delete next.token_count_waiting;
        return next;
    }, mesIds);
}

/**
 * @param {number} mesId
 * @param {(string|number)[]} path
 * @param {unknown|((node: unknown) => unknown)} value
 * @returns {ChatMessage|undefined}
 */
export function updateIn(mesId, path, value) {
    const old = _chatAt(mesId);
    if (!old) return old;

    /**
     * @param {any} node
     * @param {number} depth
     * @returns {any}
     */
    const rebuild = (node, depth) => {
        if (depth === path.length) {
            return typeof value === 'function' ? value(node) : value;
        }
        const key = path[depth];
        const src = (node === null || typeof node !== 'object') ? {} : node;
        const copy = Array.isArray(src) ? src.slice() : { ...src };
        copy[key] = rebuild(src[key], depth + 1);
        return copy;
    };

    const result = /** @type {ChatMessage} */ (rebuild(old, 0));
    _carryStoreRef(old, result);
    chat[mesId] = result;
    return result;
}


/** @type {Map<string|undefined, { done: Promise<'responded' | 'sameSwipe' | 'same'>, typing: boolean }>} */
const _firstMessageRowInFlight = new Map();

/** @type {Map<string, ChatMessage>} each unstored opening an opening request sent, by its store ref, until it is adopted */
const _firstMessagesSent = new Map();

/** A message's keys that say where it is shown rather than what it is */
const TREE_POSITION_KEYS = ['node_id'];

// script.js - see .oxlint-cycle-baseline's own history for that precedent.
/**
 * @param {string|null} integrity
 */
export function _setChatIntegrity(integrity) {
    chat_metadata.integrity = integrity ?? undefined;
}

/**
 * @param {number} mesId
 * @returns {{ first_message: { refs: string[], messages: object[] }, page_metadata?: object } | null}
 */
export function firstMessageForRequest(mesId) {
    const greetingMessage = _chatAt(mesId);
    if (!greetingMessage || !isProvisionalNodeId(greetingMessage.node_id)) return null;
    const owner = _currentOwner();
    if (!owner) return null;
    if (String(greetingMessage.mes ?? '').trim() === '') return null;

    let ref = storeRefOf(greetingMessage);
    if (ref === undefined) {
        ref = uuidv4();
        setStoreRef(greetingMessage, ref);
    }
    _firstMessagesSent.set(ref, JSON.parse(JSON.stringify(greetingMessage)));
    const message = {
        name: greetingMessage.name ?? getCurrentCharacter()?.name,
        is_user: greetingMessage.is_user === true,
        is_system: greetingMessage.is_system === true,
        send_date: greetingMessage.send_date ?? getMessageTimeStamp(),
        mes: greetingMessage.mes,
        extra: greetingMessage.extra ?? {},
        ...(typeof greetingMessage.original_avatar === 'string' ? { original_avatar: greetingMessage.original_avatar } : {}),
        ...(typeof greetingMessage.force_avatar === 'string' ? { force_avatar: greetingMessage.force_avatar } : {}),
    };
    const firstMessage = { refs: [ref], messages: [message] };
    if ('avatar_url' in owner) return { first_message: firstMessage };
    const metadataRef = uuidv4();
    _firstMessageMetadataRefs.add(metadataRef);
    return { first_message: firstMessage, page_metadata: { ref: metadataRef, target: null, set: {}, unset: [] } };
}

/**
 * @param {number} [mesId]
 * @returns {Promise<string|null>}
 */
export async function ensureFirstMessageRow(mesId = 0) {
    const saved = await _storeFirstMessage(mesId, { typing: false });
    return saved !== null && 'node' in saved && isStoredNodeId(saved.node) ? saved.node : null;
}

/**
 * @typedef {{ node: string, sameSwipe?: true } | { same: true } | null} EditSaved what saving a message came to: the node it
 *   is now, which with `sameSwipe` is the alternative with the text of the edit, that the edit went to; `same` when the
 *   edit, still being typed or made while a reply is generated, has the text of another alternative, so it isn't saved
 *   yet; null when nothing was saved
 */

/**
 * Stores the opening shown from the card at `mesId`, as the page shows it
 * @param {number} mesId
 * @param {{ typing: boolean }} options typing: the opening is an edit still being typed
 * @returns {Promise<EditSaved>}
 */
async function _storeFirstMessage(mesId, { typing }) {
    const message = _chatAt(mesId);
    if (!message) return null;
    if (isStoredNodeId(message.node_id)) return { node: message.node_id };

    const provisional = message.node_id;
    const flight = _firstMessageRowInFlight.get(provisional);
    if (flight) {
        const came = await flight.done;
        if (!(came === 'same' && flight.typing && !typing)) return _firstMessageSaved(mesId, came);
        return _storeFirstMessage(mesId, { typing });
    }
    const request = firstMessageForRequest(mesId);
    const owner = _currentOwner();
    if (!request || !owner) return null;
    /** @type {Promise<'responded' | 'sameSwipe' | 'same'>} */
    const done = (async () => {
        const response = await fetch('/api/chats/message/select', {
            method: 'POST',
            headers: getRequestHeaders(),
            body: JSON.stringify({
                ...owner,
                ...request,
                ...(typing ? { typing: true } : {}),
            }),
        });
        const chatWrite = response.ok || response.status === 409 ? await response.json().catch(() => null) : null;
        if (chatWrite?.ok === false && chatWrite.same) return 'same';
        if (response.ok && chatWrite?.sameSwipe) {
            await followSameSwipe(mesId, chatWrite.sameSwipe);
            return 'sameSwipe';
        }
        if (!response.ok) return 'responded';
        adoptStored(chatWrite?.stored);
        takeMacroValues(owner, chatWrite?.macro_values);
        takeChatLinks(chatWrite?.links);
        await takeFirstMessage(owner, chatWrite);
        return 'responded';
    })().catch(error => {
        console.warn('[greetings] Could not give this greeting a row:', error);
        return /** @type {'responded'} */ ('responded');
    }).finally(() => {
        _firstMessageRowInFlight.delete(provisional);
        for (const ref of request.first_message.refs) _firstMessagesSent.delete(ref);
    });
    _firstMessageRowInFlight.set(provisional, { done, typing });
    return _firstMessageSaved(mesId, await done);
}

/**
 * @param {number} mesId
 * @param {'responded' | 'sameSwipe' | 'same'} came what the opening's request came to
 * @returns {EditSaved}
 */
function _firstMessageSaved(mesId, came) {
    if (came === 'same') return { same: true };
    const node = _chatAt(mesId)?.node_id;
    if (came === 'sameSwipe') return typeof node === 'string' ? { node, sameSwipe: true } : null;
    return isStoredNodeId(node) ? { node } : null;
}

/**
 * The page shows `messages`, as the server sent them, from message `mesId` down, in place of what it showed there.
 * @param {number} mesId
 * @param {Record<string, any>[]} messages
 */
export function showLineFrom(mesId, messages) {
    const counted = _withArrivedCounts(messages, mesId);
    forgetStored(chat.slice(mesId).map(m => m.node_id).filter(isStoredNodeId));
    const shown = /** @type {ChatMessage[]} */ (counted.map(takeSiblingPlace));
    chat.splice(mesId, chat.length - mesId, ...shown);
    for (const message of chat.slice(mesId)) {
        if (isStoredNodeId(message.node_id)) markStoredAs(message.node_id, message);
    }
}

/**
 * @param {{ avatar_url: string } | { group_id: string }} owner
 * @param {Record<string, any>} message a message the server sent
 * @returns {Record<string, any>} a card greeting no stored opening holds named as the page names it
 */
export function asShown(owner, message) {
    if (message.node_id != null) return message;
    const shown = { ...message, node_id: unstoredGreetingNodeId(message, 'avatar_url' in owner ? owner.avatar_url : null) };
    delete shown.greeting;
    return shown;
}

/**
 * @param {ChatMessage} message
 * @returns {Record<string, any>} it as the server sends it, with its place among its siblings
 */
function asSent(message) {
    const { index, count } = siblingsOf(message);
    return { ...message, sibling_index: index, sibling_count: count };
}

/**
 * @param {number} mesId
 * @returns {import('./near-siblings.js').NearLine} the line the page shows from message `mesId` down, as the server sends
 *   it
 */
export function lineSentFrom(mesId) {
    return chat.slice(mesId).map(asSent);
}

/**
 * The page shows `messages` as its line: those it holds as they are, those the server sent (`sibling_index`) taken
 * from what it sent. What changed is drawn again (`showLineChanges`).
 * @param {Record<string, any>[]} messages
 */
export function showLine(messages) {
    let from = 0;
    while (from < messages.length && from < chat.length && messages[from] === chat[from]) from++;
    if (from === messages.length && from === chat.length) return;
    const drawn = drawnLine();
    const sent = messages.slice(from).filter(m => 'sibling_index' in m);
    const counted = _withArrivedCounts(sent, from);
    const taken = new Map(sent.map((m, i) => [m, takeSiblingPlace(counted[i])]));
    forgetStored(chat.slice(from).map(m => m.node_id).filter(isStoredNodeId));
    const next = /** @type {ChatMessage[]} */ (messages.slice(from).map(m => taken.get(m) ?? m));
    chat.splice(from, chat.length - from, ...next);
    for (const message of next) {
        if (isStoredNodeId(message.node_id) && !messages.includes(message)) markStoredAs(message.node_id, message);
    }
    showLineChanges(drawn);
}

/**
 * @typedef {{ nodeId: unknown, json: string }[]} DrawnLine the line as the page drew it, message by message
 */

/** @returns {DrawnLine} the line as the page holds it now, for `showLineChanges` once it changed */
export function drawnLine() {
    return chat.map(m => ({ nodeId: m.node_id, json: JSON.stringify(m) }));
}

/**
 * Draws what changed in the line since it was `drawn`: when it holds the same messages, each changed one again in its
 * own element and the others not at all; otherwise the line from the first change down.
 * @param {DrawnLine} drawn
 */
export function showLineChanges(drawn) {
    const changed = chat.flatMap((m, i) => (i < drawn.length && JSON.stringify(m) === drawn[i].json ? [] : [i]));
    const sameMessages = drawn.length === chat.length && chat.every((m, i) => m.node_id != null && m.node_id === drawn[i].nodeId);
    const drawnIn = (/** @type {number} */ mesId) => chatElement.children('.mes').filter(`[mesid="${mesId}"]`).length > 0;
    if (sameMessages && changed.every(drawnIn)) {
        for (const mesId of changed) addOneMessage(chat[mesId], { type: 'swipe', forceId: mesId, scroll: false, showSwipes: false });
        updateViewMessageIds();
        refreshSwipeButtons(true);
        return;
    }
    showChanged(changed[0] ?? chat.length);
}

/**
 * Draws the chat again from message `mesId` down, the message itself in its element
 * @param {number} mesId
 */
export function showChanged(mesId) {
    if (mesId < chat.length && chatElement.children('.mes').filter(`[mesid="${mesId}"]`).length) {
        addOneMessage(chat[mesId], { type: 'swipe', forceId: mesId, scroll: false, showSwipes: false });
        void redisplayChat({ startIndex: mesId + 1 });
    } else {
        void redisplayChat({ startIndex: mesId });
    }
    updateViewMessageIds();
    refreshSwipeButtons(true);
}

/**
 * The page shows the line a write's answer says the tab shows now (`shown`: the messages below `below`, or with `below`
 * null the whole line and the opening), in place of its own from there down.
 * @param {{ avatar_url: string } | { group_id: string }} owner
 * @param {any} shown
 * @returns {Promise<boolean>} false when the page shows no message `below`
 */
export async function takeShownLine(owner, shown) {
    const below = typeof shown?.below === 'string' ? chat.findIndex(m => m.node_id === shown.below) : -1;
    if (typeof shown?.below === 'string' && below < 0) return false;
    takeMacroValues(owner, shown.macro_values);
    takeChatLinks(shown.links, { replace: below < 0 });
    if (shown.chat_metadata) (await import('./metadata-store.js')).takeServerState(shown.chat_metadata);
    showLine([...chat.slice(0, below + 1), ...(Array.isArray(shown.messages) ? shown.messages : []).map(m => asShown(owner, m))]);
    if (below < 0) {
        await takeFirstMessage(owner, shown, { render: false });
        showChanged(0);
    }
    chatBoxFollowCut(shown.draft);
    return true;
}

/**
 * Shows what the server answered once an edit of message `mesId` went to the alternative with its text, and says so.
 * For a first message, the openings are the answer's or, when the page already took newer ones, those.
 * @param {number} mesId
 * @param {any} sameSwipe the answer's `sameSwipe`: the messages from `mesId` down, and for a first message its openings
 */
export async function followSameSwipe(mesId, sameSwipe) {
    const owner = _currentOwner();
    const openings = mesId === 0 && olderThanShown(owner, sameSwipe.first_message_revision) ? /** @type {any} */ (shownFirstMessageRevision).state : sameSwipe;
    showLineFrom(mesId, Array.isArray(sameSwipe.messages) ? sameSwipe.messages : []);
    if (owner) await takeFirstMessage(owner, openings, { render: false });
    if (owner) takeMacroValues(owner, sameSwipe.macro_values);
    takeChatLinks(sameSwipe.links);
    if (sameSwipe.chat_metadata) (await import('./metadata-store.js')).takeServerState(sameSwipe.chat_metadata);
    if (owner) arriveChatBox(owner, sameSwipe.draft);
    await redisplayChat({ startIndex: mesId });
    updateViewMessageIds();
    refreshSwipeButtons(true);
    const now = _chatAt(mesId);
    if (now !== undefined) _noticeSameSwipe(siblingsOf(now).index + 1);
}

/**
 * @param {number} place the alternative's number, as the swipe counter shows it
 */
function _noticeSameSwipe(swipeNumber) {
    toastr.info(t`The text is the same as swipe ${swipeNumber}, so the message shows that one.`, t`Same as swipe ${swipeNumber}`);
}

/**
 * @param {{ avatar_url: string } | { group_id: string } | null | undefined} a
 * @param {{ avatar_url: string } | { group_id: string } | null | undefined} b
 * @returns {boolean} whether both name the same chat's owner
 */
function sameOwner(a, b) {
    if (!a || !b) return false;
    return 'avatar_url' in a ? 'avatar_url' in b && a.avatar_url === b.avatar_url : 'group_id' in b && a.group_id === b.group_id;
}

/**
 * @param {unknown} named an answer or push naming the chat its openings are of: `avatar` or `group_id`
 * @returns {{ avatar_url: string } | { group_id: string } | null}
 */
export function firstMessageOwnerOf(named) {
    const n = /** @type {{ avatar?: unknown, group_id?: unknown } | null} */ (named && typeof named === 'object' ? named : null);
    if (typeof n?.group_id === 'string' && n.group_id !== '') return { group_id: n.group_id };
    if (typeof n?.avatar === 'string' && n.avatar !== '') return { avatar_url: n.avatar };
    return null;
}

/** @type {{ owner: string, run: string, at: number, state: object } | null} the opening the page shows, at its revision */
let shownFirstMessageRevision = null;

/**
 * @param {{ avatar_url: string } | { group_id: string } | null | undefined} owner
 * @param {unknown} revision a first-message state's `first_message_revision`
 * @returns {boolean} whether the opening at `revision` is older than the one the page shows of `owner`
 */
function olderThanShown(owner, revision) {
    const r = /** @type {{ run?: unknown, at?: unknown } | null | undefined} */ (revision);
    if (typeof r?.run !== 'string' || typeof r.at !== 'number') return false;
    const shown = shownFirstMessageRevision;
    return shown !== null && shown.owner === JSON.stringify(owner) && shown.run === r.run && r.at < shown.at;
}

/** @type {{ node_id: string, greeting: { id: number, hash: number, avatar: string } } | null} */
let shownGreeting = null;

/**
 * @param {ChatMessage | undefined} first the page's first message
 * @returns {{ id: number, hash: number, avatar: string } | null} the card greeting it is, as the server last said: set
 *   while it is that greeting with its current text
 */
export function firstMessageGreeting(first) {
    return shownGreeting !== null && first?.node_id === shownGreeting.node_id ? shownGreeting.greeting : null;
}

/**
 * Something changed the chat's openings (a greeting edited, an opening edited elsewhere): the page reads the opening
 * its session shows again.
 * @param {{ avatar_url: string } | { group_id: string } | null | undefined} owner the chat they are of
 * @returns {Promise<boolean>} false when the server couldn't say
 */
async function refreshFirstMessage(owner) {
    if (!owner || !sameOwner(owner, _currentOwner())) return true;
    const response = await fetch('/api/chats/first-message/state', { method: 'POST', headers: getRequestHeaders(), body: JSON.stringify(owner) }).catch(() => null);
    if (response === null || !response.ok) return false;
    await takeFirstMessage(owner, await response.json());
    return true;
}

/**
 * @param {any} edit a greeting edit's `greeting_edit`, naming the chat whose openings it changed
 */
export async function takeGreetingFirstMessageEdit(edit) {
    if (!edit || !sameOwner(edit.owner, _currentOwner())) return true;
    return refreshFirstMessage(edit.owner);
}

/**
 * Takes the opening the server says the session shows (`first_message`, with its place among the openings), from an
 * answer carrying a first-message state, or reads it again when the answer only says an opening changed
 * (`first_message_edit`).
 * @param {{ avatar_url: string } | { group_id: string } | null | undefined} owner the chat whose tree the openings are
 * @param {unknown} firstMessageState
 * @param {{ render?: boolean }} [options]
 */
export async function takeFirstMessage(owner, firstMessageState, { render = true } = {}) {
    if (!firstMessageState || typeof firstMessageState !== 'object') return;
    const state = /** @type {{ first_message?: any, first_message_edit?: any, first_message_revision?: any, first_message_macros?: unknown }} */ (firstMessageState);
    if ('first_message_edit' in state && !('first_message' in state)) {
        if (!olderThanShown(owner, state.first_message_edit?.revision)) await refreshFirstMessage(owner);
        return;
    }
    if (!('first_message' in state)) return;
    if (owner) takeMacroValues(owner, state.first_message_macros);
    if (!sameOwner(owner, _currentOwner())) return;
    const revision = state.first_message_revision;
    if (olderThanShown(owner, revision)) return;
    if (typeof revision?.run === 'string' && typeof revision.at === 'number') shownFirstMessageRevision = { owner: JSON.stringify(owner), run: revision.run, at: revision.at, state };
    const avatar = owner && 'avatar_url' in owner ? owner.avatar_url : null;
    const view = firstMessageView(state.first_message ?? null, {
        first: _chatAt(0),
        count: chat.length,
        greetingNodeId: alt => unstoredGreetingNodeId(alt, avatar),
        isStored: isStoredNodeId,
        isProvisional: isProvisionalNodeId,
    });
    if (view.kind === 'keep') return;
    shownGreeting = view.greeting && typeof view.nodeId === 'string' ? { node_id: view.nodeId, greeting: view.greeting } : null;
    if (view.kind === 'place') {
        placeAmongSiblings(0, view.place);
        if (render) refreshSwipeButtons(true);
        return;
    }
    if (view.kind === 'clear') {
        forgetStored([chat[0].node_id]);
        chat.splice(0, chat.length);
        if (render) await redisplayChat();
        return;
    }
    if (view.kind === 'show') {
        chat.push(/** @type {ChatMessage} */ (view.message));
        placeAmongSiblings(0, view.place);
        markStoredAs(view.message.node_id, chat[0]);
        claimPushedCounts();
        if (!render) return;
        await redisplayChat();
        await eventSource.emit(event_types.MESSAGE_RECEIVED, 0, 'first_message');
        await eventSource.emit(event_types.CHARACTER_MESSAGE_RENDERED, 0, 'first_message');
        return;
    }
    const current = /** @type {ChatMessage} */ (_chatAt(0));
    const wasClean = isAsStored(current);
    showLineFrom(0, [view.message]);
    placeAmongSiblings(0, view.place);
    const updated = /** @type {ChatMessage} */ (_chatAt(0));
    if (updated.node_id !== current.node_id) forgetStored([current.node_id]);
    if ((wasClean || view.displayedChanged) && typeof updated.node_id === 'string' && updated.node_id !== '') markStoredAs(updated.node_id, updated);
    claimPushedCounts();
    if (!render) return;
    if (view.displayedChanged) updateMessageBlock(0, updated);
    refreshSwipeButtons(true);
}

/** @typedef {Error & {status: number}} HttpError */

/**
 * @param {unknown} error
 * @returns {error is HttpError}
 */
function _hasHttpStatus(error) {
    return error instanceof Error && typeof (/** @type {*} */ (error).status) === 'number';
}

/**
 * @template T
 * @param {() => Promise<T>} fn
 * @param {{attempts?: number, baseDelayMs?: number}} [options]
 * @returns {Promise<T>}
 */
async function _retryTransient(fn, { attempts = 3, baseDelayMs = 500 } = {}) {
    /** @type {unknown} */
    let lastError;
    for (let i = 0; i < attempts; i++) {
        try {
            return await fn();
        } catch (error) {
            lastError = error;
            if (_hasHttpStatus(error) && error.status >= 400 && error.status < 500) throw error;
            if (i < attempts - 1) {
                await new Promise(resolve => setTimeout(resolve, baseDelayMs * Math.pow(2, i)));
            }
        }
    }
    throw lastError;
}

/** @returns {{group_id: string}|{avatar_url: string}|null} */
function _currentOwner() {
    if (selected_group != null && selected_group !== '') return { group_id: selected_group };
    const avatar = getCurrentCharacter()?.avatar;
    return avatar != null && avatar !== '' ? { avatar_url: avatar } : null;
}

/**
 * @returns {{ group_id: string } | { avatar_url: string } | null}
 */
export function currentChatOwner() {
    return _currentOwner();
}

let _lastChatOpFailureToastAt = 0;
function _reportChatOpFailure() {
    const now = Date.now();
    if (now - _lastChatOpFailureToastAt < 10_000) return;
    _lastChatOpFailureToastAt = now;
    toastr.error(t`Could not save your last change. Check your connection and try again.`, t`Save failed`);
}

/**
 * @param {string} path
 * @param {Record<string, unknown>} body
 * @param {boolean} [silent]
 * @returns {Promise<any>}
 */
async function _chatOpPost(path, body, silent = false) {
    const owner = _currentOwner();
    if (!owner) throw new Error('no character or group is selected');
    /** @type {any} */
    let chatWrite;
    try {
        chatWrite = await _retryTransient(async () => {
            const response = await fetch(path, {
                method: 'POST',
                headers: getRequestHeaders(),
                body: JSON.stringify({ ...owner, ...body }),
            });
            if (!response.ok) {
                const error = /** @type {HttpError} */ (new Error(`${path} responded ${response.status}`));
                error.status = response.status;
                throw error;
            }
            return response.json().catch(() => ({}));
        });
    } catch (error) {
        if (!silent) _reportChatOpFailure();
        throw error;
    }
    adoptStored(chatWrite?.stored);
    takeMessageCounts(chatWrite?.message_counts);
    takeAuthorship(chatWrite?.authorship);
    takeMacroValues(owner, chatWrite?.macro_values);
    takeChatLinks(chatWrite?.links);
    await takeFirstMessage(owner, chatWrite);
    return chatWrite;
}

/**
 * @param {string} path
 * @param {Record<string, unknown>} body
 * @param {number[]} acceptedStatuses
 * @returns {Promise<any>}
 */
async function _chatOpPostAccepting(path, body, acceptedStatuses) {
    const owner = _currentOwner();
    if (!owner) throw new Error('no character or group is selected');
    /** @type {any} */
    let chatWrite;
    try {
        chatWrite = await _retryTransient(async () => {
            const response = await fetch(path, {
                method: 'POST',
                headers: getRequestHeaders(),
                body: JSON.stringify({ ...owner, ...body }),
            });
            if (!response.ok && !acceptedStatuses.includes(response.status)) {
                const error = /** @type {HttpError} */ (new Error(`${path} responded ${response.status}`));
                error.status = response.status;
                throw error;
            }
            return response.json().catch(() => ({}));
        });
    } catch (error) {
        _reportChatOpFailure();
        throw error;
    }
    adoptStored(chatWrite?.stored);
    takeMessageCounts(chatWrite?.message_counts);
    takeAuthorship(chatWrite?.authorship);
    takeMacroValues(owner, chatWrite?.macro_values);
    takeChatLinks(chatWrite?.links);
    await takeFirstMessage(owner, chatWrite);
    return chatWrite;
}

/**
 * @param {number} mesId
 * @param {string|null|undefined} nodeId
 */
function _markMessageSaved(mesId, nodeId) {
    const live = mesId < chat.length ? chat[mesId] : null;
    if (live?.node_id != null && live.node_id !== '' && live.node_id === nodeId) {
        markStoredAs(live.node_id, live);
    }
}

/**
 * @param {ChatMessage} msg
 * @param {string} [text]
 * @returns {Partial<ChatMessage>}
 */
function _messageContent(msg, text = msg.mes) {
    const content = { ...msg, mes: text };
    delete content.node_id;
    return content;
}

const DERIVED_EXTRA = ['branches', 'bookmark_link', ITEMIZED_PROMPT_FLAG, 'token_count', 'token_count_hash', 'token_count_key', 'token_count_waiting', 'text_token_count'];

/**
 * @param {unknown} extra
 * @returns {Record<string, unknown>}
 */
function extraOf(extra) {
    const own = extra && typeof extra === 'object' && !Array.isArray(extra) ? { ...extra } : {};
    for (const key of DERIVED_EXTRA) delete own[key];
    return own;
}

/**
 * @param {ChatMessage} message
 * @returns {Record<string, any>}
 */
function contentOf(message) {
    /** @type {Record<string, any>} */
    const content = { ...message };
    for (const key of TREE_POSITION_KEYS) delete content[key];
    if ('extra' in content) content.extra = extraOf(content.extra);
    return JSON.parse(JSON.stringify(content));
}

/**
 * @param {Record<string, any>} before
 * @param {Record<string, any>} now
 * @returns {{ patch: Record<string, any>, unset: string[] } | null}
 */
function patchOf(before, now) {
    /** @type {Record<string, any>} */
    const patch = {};
    /** @type {string[]} */
    const unset = [];
    const isMap = (/** @type {unknown} */ v) => v !== null && typeof v === 'object' && !Array.isArray(v);
    const differ = (/** @type {Record<string, any>} */ a, /** @type {Record<string, any>} */ b, /** @type {string} */ prefix) => {
        for (const key of new Set([...Object.keys(a), ...Object.keys(b)])) {
            if (JSON.stringify(a[key]) === JSON.stringify(b[key])) continue;
            if (prefix === '' && key === 'extra' && isMap(a[key]) && isMap(b[key])) differ(a[key], b[key], 'extra.');
            else if (b[key] === undefined) unset.push(prefix + key);
            else patch[prefix + key] = b[key];
        }
    };
    differ(before, now, '');
    return Object.keys(patch).length > 0 || unset.length > 0 ? { patch, unset } : null;
}

/**
 * @param {ChatMessage} msg
 * @returns {{ node_id: string, patch?: Record<string, any>, unset?: string[], content?: Record<string, any> } | null}
 */
function _editOf(msg) {
    const nodeId = /** @type {string} */ (msg.node_id);
    const stored = _messageSnapshots.get(nodeId);
    if (stored === undefined) return { node_id: nodeId, content: _messageContent(msg) };
    const change = patchOf(contentOf(stored), contentOf(msg));
    return change === null ? null : { node_id: nodeId, ...change };
}

/**
 * @param {number} mesId
 */
function _rejectGenerating(mesId) {
    toastr.warning(t`Message #${mesId} is still being generated, so the change to it wasn't saved.`, t`Not saved yet`, { preventDuplicates: true });
}

/**
 * Saves the message as the page shows it: a card greeting not stored in the tree saves as a new stored opening. An edit
 * with the text of another of the message's alternatives isn't stored; once it is finished the message merges into that
 * alternative, as the server answers.
 * @param {number} mesId
 * @param {{ typing?: boolean, replying?: boolean }} [options] typing: the edit is still being typed; replying: a reply
 *   is being generated in the chat, so the edit can't merge the message into another yet
 * @returns {Promise<EditSaved>}
 */
export async function chatOpEdit(mesId, { typing = false, replying = false } = {}) {
    if (isReplyGenerating(mesId)) {
        _rejectGenerating(mesId);
        return null;
    }
    let msg = _chatAt(mesId);
    if (isProvisionalNodeId(msg?.node_id)) {
        const firstMessage = await _storeFirstMessage(mesId, { typing });
        if (firstMessage === null || !('node' in firstMessage) || firstMessage.sameSwipe) return firstMessage;
        // The row may have been made by a request already under way, from the text before this edit: the edit goes onto it.
        msg = _chatAt(mesId);
    }
    if (!isStoredNodeId(msg?.node_id)) return null;
    if (typeof msg.mes === 'string' && msg.mes.length === 0) return null;

    const edit = _editOf(msg);
    if (edit !== null) {
        _waitForCounts([mesId]);
        /** @type {any} */
        let chatWrite;
        try {
            chatWrite = await _chatOpPostAccepting('/api/chats/message/edit', { ...edit, ...(typing ? { typing: true } : {}), ...(replying ? { reply_pending: true } : {}) }, [409]);
        } catch (error) {
            _stopWaitingHere([mesId], { failed: true });
            throw error;
        }
        if (chatWrite?.ok === false) {
            _stopWaitingHere([mesId], { failed: true });
            if (chatWrite.same) return { same: true };
            _reportChatOpFailure();
            throw new Error(`The edit was refused: ${chatWrite.reason}`);
        }
        if (chatWrite?.sameSwipe) {
            await followSameSwipe(mesId, chatWrite.sameSwipe);
            const node = _chatAt(mesId)?.node_id;
            return typeof node === 'string' ? { node, sameSwipe: true } : null;
        }
        _stopWaitingHere([mesId]);
    }
    _markMessageSaved(mesId, msg.node_id);
    return { node: /** @type {string} */ (msg.node_id) };
}

/**
 * Stores message `mesId`, a new sibling written on the page (`SiblingPlace.draft`), after its parent: an opening, from
 * no card greeting, as a new opening of the tree. One with the text of a sibling it has is that sibling, which the
 * page shows with its line (`followSameSwipe`).
 * @param {number} mesId
 * @returns {Promise<{ node: string, same: boolean } | null>} the node it is now; null when it wasn't stored
 */
export async function chatOpStoreDraft(mesId) {
    const msg = _chatAt(mesId);
    if (!msg || msg.node_id != null || typeof msg.mes !== 'string' || msg.mes.length === 0) return null;
    if (mesId === 0) {
        updateMessage(0, { node_id: composedFirstMessageNodeId() });
        const saved = await _storeFirstMessage(0, { typing: false });
        if (saved !== null && 'node' in saved && (saved.sameSwipe || isStoredNodeId(saved.node))) return { node: saved.node, same: saved.sameSwipe === true };
        updateMessage(0, { node_id: undefined });
        return null;
    }
    const after = appendTarget(mesId);
    if (after === null) return null;
    const result = await _chatOpPost('/api/chats/message/append', { ...(typeof after === 'string' ? { after_node_id: after, typed: true } : after), messages: [_messageContent(msg)], send_keys: [null] });
    if (result?.sameSwipe) {
        await followSameSwipe(mesId, result.sameSwipe);
        const node = _chatAt(mesId)?.node_id;
        return isStoredNodeId(node) ? { node, same: true } : null;
    }
    const nodeId = result?.node_ids?.[0];
    if (!isStoredNodeId(nodeId)) return null;
    updateMessage(mesId, { node_id: nodeId });
    _markMessageSaved(mesId, nodeId);
    return { node: nodeId, same: false };
}

/**
 * @param {number[]} mesIds
 * @param {boolean} [silent]
 */
export async function chatOpEditMany(mesIds, silent = false) {
    for (const mesId of mesIds) {
        if (isProvisionalNodeId(_chatAt(mesId)?.node_id)) await ensureFirstMessageRow(mesId);
    }

    /** @type {{node_id: string, content: Partial<ChatMessage>, _mesId: number}[]} */
    const edits = [];
    for (const mesId of mesIds) {
        if (isReplyGenerating(mesId)) {
            _rejectGenerating(mesId);
            continue;
        }
        const msg = _chatAt(mesId);
        if (!isStoredNodeId(msg?.node_id)) continue;
        if (typeof msg.mes === 'string' && msg.mes.length === 0) continue;
        const edit = _editOf(msg);
        if (edit !== null) edits.push({ ...edit, _mesId: mesId });
    }
    if (!edits.length) return 0;

    const edited = edits.map(edit => edit._mesId);
    _waitForCounts(edited);
    let result;
    try {
        result = await _chatOpPost('/api/chats/message/edit-batch', {
            edits: edits.map(({ _mesId, ...edit }) => edit),
        }, silent);
    } catch (error) {
        _stopWaitingHere(edited, { failed: true });
        throw error;
    }
    _stopWaitingHere(edited);

    const rejected = new Set((result.rejected ?? []).map((/** @type {any} */ r) => r.node_id));
    for (const edit of edits) {
        if (!rejected.has(edit.node_id)) _markMessageSaved(edit._mesId, edit.node_id);
    }
    if (rejected.size) {
        console.warn('[chat] Some messages were not changed:', result.rejected);
    }
    return result.applied ?? 0;
}

/**
 * @param {number} fromIndex
 * @param {number} [toIndex]
 * @param {{ silent?: boolean }} [options]
 * @returns {Promise<string[]>}
 */
export async function chatOpAppend(fromIndex, toIndex = chat.length, { silent = false } = {}) {
    const under = appendTarget(fromIndex);
    if (under === null) return [];
    return (await chatOpAppendAfter(under, fromIndex, toIndex, { silent })).node_ids;
}

/**
 * @param {number} index
 * @returns {string | NonNullable<ReturnType<typeof firstMessageForRequest>> | null}
 */
export function appendTarget(index) {
    for (let i = index - 1; i >= 0; i--) {
        const nodeId = _chatAt(i)?.node_id;
        if (isStoredNodeId(nodeId)) return nodeId;
        if (isProvisionalNodeId(nodeId)) return firstMessageForRequest(i);
    }
    return null;
}

/**
 * @param {string | NonNullable<ReturnType<typeof firstMessageForRequest>>} after a stored message, or the unstored opening to store with the messages
 * @param {number} fromIndex
 * @param {number} [toIndex]
 * @param {{ silent?: boolean }} [options]
 * @returns {Promise<{ node_ids: string[], already_stored: string[] }>}
 */
export async function chatOpAppendAfter(after, fromIndex, toIndex = chat.length, { silent = false } = {}) {
    const messages = chat.slice(fromIndex, toIndex);
    const sendKeys = messages.map(message => storeRefOf(message) ?? null);
    const result = await _chatOpPost('/api/chats/message/append', {
        ...(typeof after === 'string' ? { after_node_id: after } : after),
        messages,
        send_keys: sendKeys,
    }, silent);
    /** @type {string[]} */
    const ids = result.node_ids ?? [];
    ids.forEach((node_id, offset) => {
        const index = fromIndex + offset;
        if (index < chat.length) updateMessage(index, { node_id });
        _markMessageSaved(index, node_id);
        const sendKey = sendKeys[offset];
        if (sendKey != null) _sendStoredListener(sendKey);
    });
    return { node_ids: ids, already_stored: result.already_stored ?? [] };
}

/**
 * @param {number} mesId
 * @param {{ silent?: boolean }} [options]
 * @returns {Promise<string|null>}
 */
export async function chatOpGraft(mesId, { silent = false } = {}) {
    const msg = _chatAt(mesId);
    if (!msg) return null;
    if (mesId + 1 >= chat.length) return (await chatOpAppend(mesId, undefined, { silent }))[0] ?? null;

    const after = appendTarget(mesId);
    if (typeof after !== 'string') return null;

    const before = _chatAt(mesId + 1)?.node_id;
    if (!isStoredNodeId(before)) return null;

    const sendKey = storeRefOf(msg);
    const result = await _chatOpPost('/api/chats/message/graft', {
        after_node_id: after,
        before_node_id: before,
        content: _messageContent(msg),
        send_key: sendKey,
    }, silent);
    if (sendKey !== undefined) _sendStoredListener(sendKey);
    const owner = _currentOwner();
    if (owner && !await takeShownLine(owner, result.shown)) await reloadCurrentChat();
    return result.node_id;
}

/**
 * @param {string} path
 * @param {Record<string, unknown>} body
 * @param {boolean} ask
 * @returns {Promise<EditTicket | null>}
 */
async function _editConfirm(path, body, ask) {
    const preview = await _chatOpPost(path, { ...body, preview: true });
    const drops = preview?.drops ?? { bookmarks: [], changes: [] };
    if (hasDrops(drops) && ask && !await askToDrop(drops, t)) return null;
    return { confirm: confirmOf(drops), drops };
}

/**
 * @typedef {object} EditTicket
 * @property {{ bookmarks: string[], changes: string[] }} confirm
 * @property {import('./edit-drops.js').Drops} drops
 */

/**
 * @param {string} path
 * @param {Record<string, unknown>} body
 * @param {EditTicket} ticket
 * @param {boolean} ask
 * @returns {Promise<any | null>}
 */
async function _applyConfirmed(path, body, ticket, ask) {
    let { confirm, drops } = ticket;
    for (;;) {
        const chatWrite = await _chatOpPostAccepting(path, { ...body, confirm }, [409]);
        if (chatWrite?.ok !== false) {
            if (!ask && hasDrops(drops)) warnDropped(drops, t);
            return chatWrite;
        }
        if (chatWrite.reason !== 'confirm' || !chatWrite.drops) {
            _reportChatOpFailure();
            throw new Error(`${path} was refused: ${chatWrite.reason}`);
        }
        drops = chatWrite.drops;
        if (ask && !await askToDrop(drops, t)) return null;
        confirm = confirmOf(drops);
    }
}

/**
 * @typedef {{ first_node_id: string, last_node_id: string, below: string | null }} CutRange the stored messages a cut of
 *   the line starts and ends on, and the message above them (null for none)
 */

/**
 * @param {number} firstMesId
 * @param {number} lastMesId
 * @returns {CutRange | null} the stored messages of the line from `firstMesId` to `lastMesId`; null when none is stored
 */
export function cutRangeOf(firstMesId, lastMesId) {
    let from = firstMesId;
    let to = lastMesId;
    while (from <= to && !isStoredNodeId(_chatAt(from)?.node_id)) from++;
    while (to >= from && !isStoredNodeId(_chatAt(to)?.node_id)) to--;
    if (from > to) return null;
    const above = from > 0 ? _chatAt(from - 1)?.node_id : null;
    return { first_node_id: /** @type {string} */ (_chatAt(from)?.node_id), last_node_id: /** @type {string} */ (_chatAt(to)?.node_id), below: isStoredNodeId(above) ? above : null };
}

/**
 * Cuts a range of the tab's line out of the tree.
 * @param {CutRange} range
 * @param {{ ask?: boolean }} [options]
 * @returns {Promise<any | false>} the line the tab shows now (`takeShownLine`); false when the person called it off
 */
export async function chatOpCut(range, { ask = false } = {}) {
    const ticket = await _editConfirm('/api/chats/message/cut', range, ask);
    if (!ticket) return false;
    const chatWrite = await _applyConfirmed('/api/chats/message/cut', range, ticket, ask);
    return chatWrite ? chatWrite.shown : false;
}

/**
 * @param {{ node_id: string, patch?: Record<string, unknown>, unset?: string[] }[]} edits
 * @returns {Promise<{ node_id: string, reason: string }[]>}
 */
export async function chatOpPatch(edits) {
    if (!edits.length) return [];
    const chatWrite = await _chatOpPostAccepting('/api/chats/message/edit-batch', { edits }, [409]);
    return Array.isArray(chatWrite?.rejected) ? chatWrite.rejected : [];
}

/**
 * @param {number} mesId
 * @param {string} text
 * @param {{ version?: boolean, typed?: boolean, extra?: Record<string, any> }} [options] version: a version made from
 *     the alternative shown, which goes where that one's versions go (an opening shown from the card is a version of
 *     that greeting wherever it goes); otherwise last. typed: the text is an edit of the message, so with the text of
 *     another of its alternatives it goes to that one, not stored. extra: the new alternative's, in place of the
 *     message's; with a `reasoning` it may have no text
 * @returns {Promise<string | { sameSwipe: object } | null>} the new alternative's node; `sameSwipe`: the answer saying which
 *     alternative a typed one went to (`followSameSwipe`)
 */
export async function chatOpAddSwipe(mesId, text, { version = false, typed = false, extra = undefined } = {}) {
    const found = _chatAt(mesId);
    const msg = found && extra !== undefined ? { ...found, extra } : found;
    if (typeof text !== 'string' || (!text.length && typeof extra?.reasoning !== 'string')) return null;
    /** @type {any} */
    let created;
    if (mesId === 0 && msg && !isStoredNodeId(msg.node_id) && _currentOwner()) {
        created = await _chatOpPost('/api/chats/message/swipe', { first_message: true, contents: [_messageContent(msg, text)], ...(typed ? { typed: true } : {}) });
    } else {
        if (!isStoredNodeId(msg?.node_id)) return null;
        created = await _chatOpPost('/api/chats/message/swipe', {
            sibling_node_id: msg.node_id,
            contents: [_messageContent(msg, text)],
            ...(version ? { insertAt: { from: msg.node_id } } : {}),
            ...(typed ? { typed: true } : {}),
        });
    }
    if (created?.sameSwipe) return { sameSwipe: created.sameSwipe };
    const nodeId = created?.node_ids?.[0] ?? null;
    const shown = _chatAt(mesId);
    if (isStoredNodeId(nodeId) && !('first_message' in (created ?? {})) && shown?.node_id === found?.node_id) {
        const { index, count } = siblingsOf(shown);
        placeAmongSiblings(mesId, { index, count: count + 1 });
    }
    return nodeId;
}

/**
 * @typedef {object} MessagePlace where a message the server makes goes in the open chat
 * @property {string} [after] the stored message it goes under; by default the last one the chat shows
 * @property {string} [before] the message under `after` it goes above
 */

/**
 * Has the server make a message (`/api/chats/message/<route>`) and store it in the open chat, and shows the line the
 * answer says the tab shows. In a chat that shows no stored message it goes under the opening shown, or is the opening.
 * @param {string} route
 * @param {Record<string, unknown>} fields
 * @param {MessagePlace} place
 * @returns {Promise<string | null>} the stored message's node
 */
async function _chatOpSendMade(route, fields, { after, before }) {
    const owner = _currentOwner();
    if (!owner) throw new Error('no character or group is selected');
    const target = after ?? appendTarget(chat.length);
    const result = await _chatOpPost(`/api/chats/message/${route}`, {
        ...fields,
        ...(typeof target === 'string' ? { after_node_id: target } : target ?? {}),
        ...(before === undefined ? {} : { before_node_id: before }),
        send_key: uuidv4(),
    });
    if (!await takeShownLine(owner, result.shown)) await reloadCurrentChat();
    return result.node_ids?.[0] ?? result.node_id ?? null;
}

/**
 * Sends a message as a character: the one named `name` (a character's name or avatar file; the open chat's own first),
 * with the avatar of the one named `avatar` when given.
 * @param {{ text: string, name: string, avatar?: string, compact?: boolean } & MessagePlace} message
 * @returns {Promise<string | null>} the stored message's node
 */
export function chatOpSendAs({ text, name, avatar, compact, after, before }) {
    return _chatOpSendMade('send-as', { text, name, avatar, compact }, { after, before });
}

/**
 * Sends a narrator message, under `name` or the chat's narrator name.
 * @param {{ text: string, name?: string, compact?: boolean } & MessagePlace} message
 * @returns {Promise<string | null>} the stored message's node
 */
export function chatOpSendNarrator({ text, name, compact, after, before }) {
    return _chatOpSendMade('narrator', { text, name, compact }, { after, before });
}

/**
 * Sends a comment: a message no prompt has.
 * @param {{ text: string, compact?: boolean } & MessagePlace} message
 * @returns {Promise<string | null>} the stored message's node
 */
export function chatOpSendComment({ text, compact, after, before }) {
    return _chatOpSendMade('comment', { text, compact }, { after, before });
}

/**
 * @param {string|null|undefined} nodeId
 * @param {{ ask?: boolean }} [options]
 * @returns {Promise<EditTicket | null>}
 */
export async function chatOpReadySwipeDelete(nodeId, { ask = false } = {}) {
    if (!isStoredNodeId(nodeId)) return null;
    return _editConfirm('/api/chats/message/swipe/delete', { node_id: nodeId }, ask);
}

/**
 * @param {string|null|undefined} nodeId
 * @param {string|null|undefined} currentNodeId
 * @param {EditTicket} ticket
 * @param {{ ask?: boolean }} [options]
 * @returns {Promise<boolean>}
 */
export async function chatOpDeleteSwipeNode(nodeId, currentNodeId, ticket, { ask = false } = {}) {
    if (nodeId === currentNodeId || !isStoredNodeId(nodeId)) return false;
    return !!await _applyConfirmed('/api/chats/message/swipe/delete', { node_id: nodeId }, ticket, ask);
}
