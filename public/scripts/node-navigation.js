import { takeMacroValues } from './macro-values.js';
import { getCurrentCharacter,
    redisplayChat, updateViewMessageIds, refreshSwipeButtons,
} from '../script.js';
import { chat } from './chat-state.js';
import { selected_group } from './group-chats.js';
import { _setChatIntegrity, showLineFrom, takeFirstMessage } from './chat-store.js';
import { isProvisionalNodeId, isStoredNodeId, unstoredGreetingNodeId } from './node-identity.js';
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
 * @param {Exclude<import('./switch-chatMove.js').SwitchOutcome, { chatMove: any }>} why
 */
function noticeSwitchNotSaved(why) {
    if ('rejected' in why && why.rejected === 'outdated') return;
    toastr.warning(switchNotSavedText(why), t`Not saved`, { preventDuplicates: true });
}

/**
 * @param {Exclude<import('./switch-chatMove.js').SwitchOutcome, { chatMove: any }>} why
 * @returns {string}
 */
function switchNotSavedText(why) {
    if ('unreachable' in why) return t`The switch to this swipe wasn't saved, because the server couldn't be reached. The message is back as it was.`;
    switch (why.rejected) {
        case 'unknown node': return t`The switch to this swipe wasn't saved, because the swipe was deleted. The message is back as it was.`;
        case 'unknown chat': return t`The switch to this swipe wasn't saved, because this chat was deleted. The message is back as it was.`;
        default: return t`The switch to this swipe wasn't saved, because the server ran into an error; its console has the details. The message is back as it was.`;
    }
}

/**
 * Goes to a sibling of message `mesId`: the one at `index` among its siblings, or the stored message `node_id`. The
 * page shows the line the server answers with from `mesId` down; a refusal leaves the page as it was and says why.
 * @param {number} mesId
 * @param {{ index: number } | { node_id: string }} sibling
 * @returns {Promise<boolean>} whether the page shows the sibling
 */
export async function goToSibling(mesId, sibling) {
    const owner = openChat();
    const parent = mesId === 0 ? null : chat[mesId - 1]?.node_id;
    if (!owner || (parent !== null && !isStoredNodeId(parent))) return false;
    const move = moveChatBox({ chat: owner, owner: null });
    const target = 'node_id' in sibling ? { node_id: sibling.node_id } : { sibling: { parent, index: sibling.index } };
    const reply = await askSwitch('/api/chats/message/select', { ...owner, ...target, leaving: move.leaving });
    if (!('chatMove' in reply) || !reply.chatMove.message) {
        move.undo();
        noticeSwitchNotSaved('chatMove' in reply ? { rejected: 'error' } : reply);
        return false;
    }
    const answer = reply.chatMove;
    chatBoxLeft(answer.left);
    takeMacroValues(owner, answer.macro_values);
    takeChatLinks(answer.links);
    if ('avatar_url' in owner) _setChatIntegrity(null);
    await takeStateFrom(answer);
    const reached = answer.message.node_id == null
        ? { ...answer.message, node_id: unstoredGreetingNodeId(answer.message, 'avatar_url' in owner ? owner.avatar_url : null) }
        : answer.message;
    showLineFrom(mesId, [reached, ...(answer.messages ?? [])]);
    if (mesId === 0) await takeFirstMessage(owner, answer, { render: false });
    move.arrive(answer.draft);
    _snapshotMessages();
    return true;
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
