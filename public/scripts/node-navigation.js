import { takeMacroValues } from './macro-values.js';
import { getCurrentCharacter,
    redisplayChat, updateViewMessageIds, refreshSwipeButtons, addOneMessage, chatElement,
} from '../script.js';
import { chat } from './chat-state.js';
import { selected_group } from './group-chats.js';
import { _setChatIntegrity, showLineFrom, siblingsOf, takeFirstMessage, takeSiblingPlace } from './chat-store.js';
import { keepNearSibling } from './near-siblings.js';
import { isProvisionalNodeId, isStoredNodeId, unstoredGreetingNodeId } from './node-identity.js';
import { _snapshotMessages, forgetStored, markStoredAs } from './generation.js';
import { chatBoxLeft, moveChatBox } from './chat-box.js';
import { takeChatLinks } from './chat-links.js';
import { t } from './i18n.js';
import { askSwitch } from './switch-outcome.js';
import { getRequestHeaders } from './request-headers.js';

/**
 * @param {{ chat_metadata?: ChatMetadata } | null | undefined} selection
 */
async function takeStateFrom(selection) {
    if (!selection?.chat_metadata) return;
    const { takeServerState } = await import('./metadata-store.js');
    takeServerState(selection.chat_metadata);
}

/** @returns {{ avatar_url: string } | { group_id: string } | null} the chat open now, as the chat box names it */
function openChat() {
    if (selected_group != null && selected_group !== '') return { group_id: String(selected_group) };
    const avatar = getCurrentCharacter()?.avatar;
    return avatar != null ? { avatar_url: avatar } : null;
}

/**
 * @typedef {{ messages?: ChatMessage[], ancestry?: ChatMessage[], draft?: import('./chat-box.js').Draft, left?: unknown, links?: unknown, macro_values?: unknown, chat_metadata?: ChatMetadata }} NodeSelection
 */

/**
 * Says the switch to an alternative wasn't saved and why, the message being back as it was; an outdated page's own
 * notice says it for every write (`showReloadNotice`)
 * @param {Exclude<import('./switch-outcome.js').SwitchOutcome, { chatMove: any }>} why
 */
function noticeSwitchNotSaved(why) {
    if ('rejected' in why && why.rejected === 'outdated') return;
    toastr.warning(switchNotSavedText(why), t`Not saved`, { preventDuplicates: true });
}

/**
 * @param {Exclude<import('./switch-outcome.js').SwitchOutcome, { chatMove: any }>} why
 * @returns {string}
 */
function switchNotSavedText(why) {
    if ('unreachable' in why) return t`The switch to this swipe wasn't saved, because the server couldn't be reached. The message is back as it was.`;
    if (why.refusal?.shown) {
        return why.rejected === 'no sibling'
            ? t`The switch to this swipe wasn't saved, because the swipe was deleted elsewhere. The chat is shown as it is now.`
            : t`The switch to this swipe wasn't saved, because the message it was made from was deleted elsewhere. The chat is shown as it is now.`;
    }
    switch (why.rejected) {
        case 'unknown node': return t`The switch to this swipe wasn't saved, because the swipe was deleted. The message is back as it was.`;
        case 'unknown chat': return t`The switch to this swipe wasn't saved, because this chat was deleted. The message is back as it was.`;
        default: return t`The switch to this swipe wasn't saved, because the server ran into an error; its console has the details. The message is back as it was.`;
    }
}

/**
 * @typedef {object} Move a move to a sibling, made at once and confirmed by the server's answer
 * @property {number} mesId the message moved from
 * @property {ChatMessage[]} above the messages above it as the page showed them when the move was made
 * @property {import('./chat-box.js').ChatBoxMove} box
 * @property {any} [answer] the server's, once it made the move
 * @property {any} [shown] the line the tab shows, once the server refused the move with it
 */

/**
 * The moves made since the page last showed what the server answered, in the order made, and the messages the page
 * showed before the first. Each is sent once the one before it is answered, so the server makes them in that order.
 * @type {{ before: ChatMessage[], moves: Move[] } | null}
 */
let unconfirmed = null;

/** @type {Promise<unknown>} */
let sending = Promise.resolve();

/** @type {Promise<unknown>} */
let taken = Promise.resolve();

/**
 * @returns {boolean} whether a move the page shows is still to be answered
 */
export function movesUnconfirmed() {
    return unconfirmed !== null;
}

/**
 * @returns {Promise<void>} resolves once every move made so far is answered and its answer taken
 */
export async function movesAnswered() {
    await taken;
}

/**
 * @param {{ avatar_url: string } | { group_id: string }} owner
 * @param {Record<string, any>} message a message the server sent
 * @returns {Record<string, any>} a card greeting no stored opening holds named as the page names it
 */
function asShown(owner, message) {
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
 * from what it sent. What changed is drawn again.
 * @param {Record<string, any>[]} messages
 */
function showLine(messages) {
    let from = 0;
    while (from < messages.length && from < chat.length && messages[from] === chat[from]) from++;
    if (from === messages.length && from === chat.length) return;
    const drawn = chat.slice(from).map(m => JSON.stringify(m));
    forgetStored(chat.slice(from).map(m => m.node_id).filter(isStoredNodeId));
    const sent = new Set(messages.slice(from).filter(m => 'sibling_index' in m));
    const next = /** @type {ChatMessage[]} */ (messages.slice(from).map(m => (sent.has(m) ? takeSiblingPlace(m) : m)));
    chat.splice(from, chat.length - from, ...next);
    for (const message of next) {
        if (isStoredNodeId(message.node_id) && !messages.includes(message)) markStoredAs(message.node_id, message);
    }
    const same = drawn.length === next.length && next.every((m, i) => JSON.stringify(m) === drawn[i]);
    showChanged(same ? chat.length : from);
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
 * Goes to a sibling of message `mesId`: the one at `index` among its siblings, the stored message `node_id`, the
 * message `message` (`nameOf`), or the sibling `beside` a message on a side. With `shown`, the page shows it at once,
 * as pending until the server answers; otherwise once the server answers. The page then shows the line the server
 * answers with from `mesId` down. A refusal says why, and shows the line the tab shows when the server answers with it,
 * else what the page showed before.
 * @param {number} mesId
 * @param {{ index: number } | { node_id: string } | { message: object } | { beside: { of: object, side: import('./near-siblings.js').Side } }} sibling
 * @param {{ shown?: { line: import('./near-siblings.js').NearLine, side?: import('./near-siblings.js').Side } }} [options]
 *   the sibling and its line, as the page holds them, and the side of the message it is on
 * @returns {Promise<boolean>} whether the page shows the sibling, or with `shown` the move pending
 */
export async function goToSibling(mesId, sibling, { shown } = {}) {
    const owner = openChat();
    const parent = mesId === 0 ? null : chat[mesId - 1]?.node_id;
    if (!owner || (parent !== null && !isStoredNodeId(parent))) return false;
    const box = moveChatBox({ chat: owner, owner: null });
    /** @type {Move} */
    const move = { mesId, above: chat.slice(0, mesId), box };
    unconfirmed ??= { before: chat.slice(), moves: [] };
    unconfirmed.moves.push(move);
    const target = 'index' in sibling ? { sibling: { parent, index: sibling.index } } : sibling;
    const reply = sending.then(() => askSwitch('/api/chats/message/select', { ...owner, ...target, leaving: box.leaving }));
    sending = reply;
    const done = reply.then(r => answered(owner, move, r));
    taken = done;
    if (!shown) return done;
    const left = lineSentFrom(mesId);
    showLine([...move.above, ...shown.line.map(m => asShown(owner, m))]);
    if (shown.side) keepNearSibling(owner, chat[mesId], shown.side, left);
    return true;
}

/**
 * Takes the server's answer to a move. Once the last move made is answered, the page shows what the last one the server
 * made answered with, or, when it made none, what it showed before them.
 * @param {{ avatar_url: string } | { group_id: string }} owner
 * @param {Move} move
 * @param {import('./switch-outcome.js').SwitchOutcome} reply
 * @returns {Promise<boolean>} whether the server made the move
 */
async function answered(owner, move, reply) {
    const made = 'chatMove' in reply && reply.chatMove.message ? reply.chatMove : null;
    if (made) {
        move.answer = made;
        chatBoxLeft(made.left);
        takeMacroValues(owner, made.macro_values);
        takeChatLinks(made.links);
    } else {
        if ('refusal' in reply && reply.refusal?.shown) move.shown = reply.refusal.shown;
        noticeSwitchNotSaved('chatMove' in reply ? { rejected: 'error' } : reply);
    }
    const chain = unconfirmed;
    if (chain?.moves.at(-1) !== move) return made !== null;
    unconfirmed = null;
    const last = chain.moves.findLast(m => m.answer !== undefined || m.shown !== undefined);
    for (const m of [...chain.moves].reverse()) {
        if (m === last) break;
        m.box.undo();
    }
    if (!last) {
        showLine(chain.before);
        return false;
    }
    if (last.shown !== undefined) {
        const now = last.shown;
        takeMacroValues(owner, now.macro_values);
        takeChatLinks(now.links, { replace: true });
        if ('avatar_url' in owner) _setChatIntegrity(null);
        await takeStateFrom(now);
        showLine((now.messages ?? []).map((/** @type {Record<string, any>} */ m) => asShown(owner, m)));
        await takeFirstMessage(owner, now, { render: false });
        showChanged(0);
        last.box.arrive(now.draft);
        _snapshotMessages();
        return made !== null;
    }
    const answer = last.answer;
    if ('avatar_url' in owner) _setChatIntegrity(null);
    await takeStateFrom(answer);
    showLine([...last.above, ...[answer.message, ...(answer.messages ?? [])].map(m => asShown(owner, m))]);
    if (last.mesId === 0) await takeFirstMessage(owner, answer, { render: false });
    last.box.arrive(answer.draft);
    _snapshotMessages();
    refreshSwipeButtons(true);
    return made !== null;
}

/**
 * The stored message at `index` among message `mesId`'s siblings
 * @param {number} mesId
 * @param {number} index
 * @returns {Promise<string|null>} null for a card greeting no stored opening holds, or when the server can't say
 */
export async function siblingNodeIdAt(mesId, index) {
    const owner = openChat();
    const message = /** @type {ChatMessage | undefined} */ (chat[mesId]);
    const opening = mesId === 0;
    if (!owner || (!opening && !isStoredNodeId(message?.node_id))) return null;
    const response = await fetch(opening ? '/api/chats/first-message/swipes' : '/api/chats/swipes', {
        method: 'POST',
        headers: getRequestHeaders(),
        body: JSON.stringify({ ...(opening ? owner : { node_id: message.node_id }), offset: index, limit: 1 }),
    }).catch(() => null);
    if (response === null || !response.ok) return null;
    const nodeId = (await response.json())?.swipes?.[0]?.node_id;
    return isStoredNodeId(nodeId) ? nodeId : null;
}

/**
 * @param {string} targetNodeId
 */
async function _persistNodeSelection(targetNodeId) {
    const avatar = getCurrentCharacter()?.avatar;
    if (avatar == null || isProvisionalNodeId(targetNodeId)) {
        return;
    }
    const move = moveChatBox({ chat: { avatar_url: avatar } });
    try {
        const response = await fetch('/api/chats/message/select', {
            method: 'POST',
            headers: getRequestHeaders(),
            body: JSON.stringify({ avatar_url: avatar, node_id: targetNodeId, leaving: move.leaving }),
        });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        _setChatIntegrity(null);
        const selection = await response.json();
        chatBoxLeft(selection.left);
        takeMacroValues({ avatar_url: avatar }, selection.macro_values);
        takeChatLinks(selection.links);
        await takeStateFrom(selection);
        move.arrive(selection.draft);
    } catch (error) {
        move.undo();
        console.warn('[switchToNode] Failed to persist the selection:', error);
    }
}

/**
 * @param {string} targetNodeId
 * @returns {Promise<boolean>}
 */
export async function switchToNode(targetNodeId) {
    if (selected_group != null || chat.length === 0) {
        return false;
    }

    const alreadyLoadedAt = chat.findIndex(m => m.node_id === targetNodeId);
    if (alreadyLoadedAt >= 0) {
        await _persistNodeSelection(targetNodeId);
        return true;
    }

    const avatar = getCurrentCharacter()?.avatar;
    if (avatar == null || isProvisionalNodeId(targetNodeId)) {
        return false;
    }
    /** @type {ChatMessage[]|undefined} */
    let ancestry;
    /** @type {ChatMessage[]} */
    let below = [];
    const move = moveChatBox({ chat: { avatar_url: avatar }, owner: null });
    try {
        const response = await fetch('/api/chats/message/select', {
            method: 'POST',
            headers: getRequestHeaders(),
            body: JSON.stringify({ avatar_url: avatar, node_id: targetNodeId, with_ancestry: true, leaving: move.leaving }),
        });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const selection = await response.json();
        chatBoxLeft(selection?.left);
        ancestry = selection?.ancestry;
        below = selection?.messages ?? [];
        takeMacroValues({ avatar_url: avatar }, selection?.macro_values);
        takeChatLinks(selection?.links, { replace: true });
        _setChatIntegrity(null);
        await takeStateFrom(selection);
        move.arrive(selection?.draft);
    } catch (error) {
        move.undo();
        console.warn('[switchToNode] Failed to go to the message:', error);
        return false;
    }
    if (!Array.isArray(ancestry) || ancestry.length === 0) {
        return false;
    }

    let forkPos = -1;
    let forkAncestryIdx = -1;
    for (let j = ancestry.length - 1; j >= 0; j--) {
        const idx = chat.findIndex(m => m.node_id === ancestry[j].node_id);
        if (idx >= 0) {
            forkPos = idx;
            forkAncestryIdx = j;
            break;
        }
    }
    if (forkPos < 0) {
        return false;
    }

    const between = ancestry.slice(forkAncestryIdx + 1);

    showLineFrom(forkPos + 1, [...between, ...below]);

    _snapshotMessages();

    await redisplayChat({ startIndex: forkPos + 1 });
    updateViewMessageIds();
    refreshSwipeButtons(true);
    return true;
}
