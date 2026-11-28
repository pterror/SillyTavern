import { takeMacroValues } from './macro-values.js';
import { getCurrentCharacter,
    redisplayChat, updateViewMessageIds, refreshSwipeButtons,
} from '../script.js';
import { chat } from './chat-state.js';
import { selected_group } from './group-chats.js';
import { _setChatIntegrity, asShown, lineSentFrom, showLine, showLineFrom, takeFirstMessage, takeShownLine } from './chat-store.js';
import { keepNearSibling, nameOf, siblingAt, takeNearSiblings } from './near-siblings.js';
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
 * Goes to a sibling of message `mesId`: the one at `index` among its siblings, the stored message `node_id`, the
 * message `message` (`nameOf`), or the sibling `beside` a message on a side. With `shown`, the page shows it at once,
 * as pending until the server answers; otherwise once the server answers. The page then shows the line the server
 * answers with from `mesId` down; for a `message` it didn't show at once, which may be none of `mesId`'s siblings, the
 * whole line. A refusal says why, and shows the line the tab shows when the server answers with it,
 * else what the page showed before.
 * @param {number} mesId
 * @param {{ index: number } | { node_id: string } | { message: object } | { beside: { of: object, side: import('./near-siblings.js').Side } }} sibling
 * @param {{ shown?: { line: import('./near-siblings.js').NearLine, rest?: Promise<import('./near-siblings.js').NearLine | null> } }} [options]
 *   the sibling and its line, as the page holds them; with `rest`, the line holds only the sibling, and the page shows
 *   the line `rest` brings while the move is the last one made and still to be answered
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
    const whole = 'message' in sibling && !shown;
    const reply = sending.then(() => askSwitch('/api/chats/message/select', { ...owner, ...target, ...(whole ? { with_ancestry: true } : {}), leaving: box.leaving }));
    sending = reply;
    const done = reply.then(r => answered(owner, move, r));
    taken = done;
    if (!shown) return done;
    keepNearSibling(owner, lineSentFrom(mesId));
    showLine([...move.above, ...shown.line.map(m => asShown(owner, m))]);
    const reached = chat[mesId];
    void shown.rest?.then(line => {
        if (!line || unconfirmed?.moves.at(-1) !== move || chat[mesId] !== reached) return;
        showLine([...move.above, reached, ...line.slice(1).map(m => asShown(owner, m))]);
    });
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
        takeChatLinks(made.links, { replace: Array.isArray(made.ancestry) });
        takeNearSiblings(owner, made.beside);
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
 * The message at `index` among message `mesId`'s siblings: from the siblings the page holds, else as the server has them
 * @param {number} mesId
 * @param {number} index
 * @returns {Promise<{ node_id: string } | { greeting_id: number, avatar: string } | null>} as `nameOf` names it; null
 *   when there is none there, or the server can't say
 */
export async function siblingNameAt(mesId, index) {
    const owner = openChat();
    const message = /** @type {ChatMessage | undefined} */ (chat[mesId]);
    const opening = mesId === 0;
    if (!owner || !message || (!opening && !isStoredNodeId(message.node_id))) return null;
    const held = siblingAt(owner, message, index);
    if (held !== undefined) return held && nameOf(owner, held);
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
 * The stored message at `index` among message `mesId`'s siblings
 * @param {number} mesId
 * @param {number} index
 * @returns {Promise<string|null>} null for a card greeting no stored opening holds, or when the server can't say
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
        takeNearSiblings({ avatar_url: avatar }, selection.beside);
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
        takeNearSiblings({ avatar_url: avatar }, selection?.beside);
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
