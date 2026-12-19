import { takeMacroValues } from './macro-values.js';
import { getCurrentCharacter,
    redisplayChat, updateViewMessageIds, refreshSwipeButtons,
} from '../script.js';
import { chat } from './chat-state.js';
import { selected_group } from './group-chats.js';
import { _setChatIntegrity, asShown, lineSentFrom, showLine, showLineFrom, takeFirstMessage, takeShownLine } from './chat-store.js';
import { keepNearSibling } from './near-siblings.js';
import { isProvisionalNodeId, isStoredNodeId } from './node-identity.js';
import { _snapshotMessages } from './generation.js';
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

/** @returns {{ avatar_url: string } | { group_id: string } | null} open chat's owner, in the shape `moveChatBox` takes */
function openChat() {
    if (selected_group != null && selected_group !== '') return { group_id: String(selected_group) };
    const avatar = getCurrentCharacter()?.avatar;
    return avatar != null ? { avatar_url: avatar } : null;
}

/**
 * @typedef {{ messages?: ChatMessage[], ancestry?: ChatMessage[], draft?: import('./chat-box.js').Draft, left?: unknown, links?: unknown, macro_values?: unknown, chat_metadata?: ChatMetadata }} NodeSelection
 */

/**
 * Warns that a swipe switch wasn't saved. Silent for `rejected: 'outdated'`, which `showReloadNotice` already reports.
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
 * @typedef {object} Move optimistic switch to a sibling, pending until the server answers
 * @property {number} mesId
 * @property {ChatMessage[]} above `chat.slice(0, mesId)` at the time of the move
 * @property {import('./chat-box.js').ChatBoxMove} box
 * @property {any} [answer] server's `chatMove`, set if the server made the move
 * @property {any} [shown] `refusal.shown` line, set if the server refused the move and sent the current line
 */

/**
 * Pending moves in order, plus `chat` from before the first one. Requests are chained through `sending`, so the
 * server applies them in the same order. Null when nothing is pending.
 * @type {{ before: ChatMessage[], moves: Move[] } | null}
 */
let unconfirmed = null;

/** @type {Promise<unknown>} */
let sending = Promise.resolve();

/** @type {Promise<unknown>} */
let taken = Promise.resolve();

/**
 * @returns {boolean} whether any move is still waiting for the server
 */
export function movesUnconfirmed() {
    return unconfirmed !== null;
}

/**
 * @returns {Promise<void>} resolves once every move so far is answered and applied
 */
export async function movesAnswered() {
    await taken;
}

/**
 * Switches message `mesId` to a sibling, selected by `index`, stored `node_id`, `message` (a `nameOf` name), or
 * `beside` another message on a given side. With `shown`, renders the sibling immediately and reconciles when the
 * server answers; otherwise renders after the answer. The answer's line replaces `chat` from `mesId` down, or the
 * whole chat for a `message` without `shown`, since that message need not be a sibling of `mesId`. On refusal,
 * warns and renders `refusal.shown` if the server sent it, else restores the previous `chat`.
 * @param {number} mesId
 * @param {{ index: number } | { node_id: string } | { message: object } | { beside: { of: object, side: import('./near-siblings.js').Side } }} sibling
 * @param {{ shown?: { line: import('./near-siblings.js').NearLine, side?: import('./near-siblings.js').Side } }} [options]
 *   `line`: the sibling and the messages below it, as cached on the page; `side`: which side of `chat[mesId]` it is on
 * @returns {Promise<boolean>} without `shown`, whether the switch succeeded; with `shown`, true once rendered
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
    const whole = 'message' in sibling && !shown;
    const reply = sending.then(() => askSwitch('/api/chats/message/select', { ...owner, ...target, ...(whole ? { with_ancestry: true } : {}), leaving: box.leaving }));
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
 * Applies the server's answer to `move`. Rendering waits for the last pending move: then the chat shows the answer of
 * the latest move with an `answer` or `shown`, undoing the chat box moves after it, or `unconfirmed.before` if none.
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
        takeChatLinks(made.links, { replace: Array.isArray(made.ancestry) });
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
        if ('avatar_url' in owner) _setChatIntegrity(null);
        await takeShownLine(owner, last.shown);
        last.box.arrive(last.shown.draft);
        _snapshotMessages();
        return made !== null;
    }
    const answer = last.answer;
    if ('avatar_url' in owner) _setChatIntegrity(null);
    await takeStateFrom(answer);
    const whole = Array.isArray(answer.ancestry) && answer.ancestry.length > 0;
    const reached = [...(whole ? answer.ancestry : [answer.message]), ...(answer.messages ?? [])].map(m => asShown(owner, m));
    showLine(whole ? reached.map((m, i) => (i < last.above.length && last.above[i].node_id === m.node_id ? last.above[i] : m)) : [...last.above, ...reached]);
    if (last.mesId === 0) await takeFirstMessage(owner, answer, { render: false });
    last.box.arrive(answer.draft);
    _snapshotMessages();
    refreshSwipeButtons(true);
    return made !== null;
}

/**
 * @param {number} mesId
 * @param {number} index sibling index, as the server orders them
 * @returns {Promise<{ node_id: string } | { greeting_id: number, avatar: string } | null>} in `nameOf` form; null if
 *   there is no sibling at `index` or the request fails
 */
export async function siblingNameAt(mesId, index) {
    const owner = openChat();
    const message = /** @type {ChatMessage | undefined} */ (chat[mesId]);
    const opening = mesId === 0;
    if (!owner || !message || (!opening && !isStoredNodeId(message.node_id))) return null;
    const response = await fetch(opening ? '/api/chats/first-message/swipes' : '/api/chats/swipes', {
        method: 'POST',
        headers: getRequestHeaders(),
        body: JSON.stringify({ ...(opening ? owner : { node_id: message.node_id }), offset: index, limit: 1 }),
    }).catch(() => null);
    if (response === null || !response.ok) return null;
    const there = (await response.json())?.swipes?.[0];
    if (!there) return null;
    if (isStoredNodeId(there.node_id)) return { node_id: there.node_id };
    const greeting = there.greeting;
    return Number.isInteger(greeting?.id) && typeof greeting?.avatar === 'string' ? { greeting_id: greeting.id, avatar: greeting.avatar } : null;
}

/**
 * @param {number} mesId
 * @param {number} index
 * @returns {Promise<string|null>} sibling's `node_id`; null for a card greeting not yet stored, or if the request fails
 */
export async function siblingNodeIdAt(mesId, index) {
    const name = await siblingNameAt(mesId, index);
    return name !== null && 'node_id' in name ? name.node_id : null;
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
        console.warn('switchToNode: saving selection failed:', error);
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
        console.warn('switchToNode: select request failed:', error);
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
