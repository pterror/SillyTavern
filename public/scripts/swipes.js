import { SWIPE_DIRECTION, SWIPE_SOURCE } from './constants.js';
import { t } from './i18n.js';
import { confirmsDelete } from './power-user.js';
import { getTokenizerState } from './tokenizers.js';
import { copyText } from './utils.js';
import { isStoredNodeId } from './node-identity.js';
import { newUi } from './new-ui-page.js';
import { text } from '../../packages/protocol/src/text.js';
import { applyServerGreetings, deleteSwipe, isMessageSwipeable, isSwipingAllowed, messageIdOf, swipe, updateSwipeCounter } from '/script.js';
import { currentChatOwner, placeAmongSiblings, siblingsOf } from './chat-store.js';
import { nameOf } from './near-siblings.js';
import { chat } from '/scripts/chat-state.js';

/**
 * @param {number} messageId
 * @returns {boolean}
 */
export function canOpenSwipePickerForMessage(messageId) {
    const message = chat[messageId];
    if (!message) {
        return false;
    }
    return siblingsOf(message).count > 1 && !message.extra?.isSmallSys && message.extra?.swipeable !== false;
}

/**
 * @param {number} messageId
 * @returns {import('@st/protocol/text').Text | null}
 */
function cantGo(messageId) {
    if (!isSwipingAllowed()) return text`The chat can't change its messages now (a reply is being written).`;
    if (!isMessageSwipeable(messageId, chat[messageId])) return text`This message can't be swiped now (a message above it is being edited).`;
    return null;
}

/**
 * @param {number} messageId
 * @returns {boolean}
 */
export function canJumpToSwipeForMessage(messageId) {
    return canOpenSwipePickerForMessage(messageId) && cantGo(messageId) === null;
}

/**
 * @param {number} messageId
 * @param {{ node_id: string } | { greeting_id: number, avatar: string }} to a sibling, in `nameOf` form
 */
async function go(messageId, to) {
    const message = chat[messageId];
    const owner = currentChatOwner();
    if (!message || !owner || JSON.stringify(nameOf(owner, message)) === JSON.stringify(to)) return;
    await swipe(null, SWIPE_DIRECTION.RIGHT, { source: SWIPE_SOURCE.SWIPE_PICKER, forceMesId: messageId, forceSibling: to });
}

/** @type {import('/ui/entry.js').StartOptions['swipes']} */
export const swipesOldPage = {
    tokenizer: () => getTokenizerState(),
    cantGo,
    async go(messageId, to) {
        if (to.nodeId !== null) await go(messageId, { node_id: to.nodeId });
        else if (to.card !== null) await go(messageId, { greeting_id: to.card.id, avatar: to.card.avatar });
    },
    confirmRemove: confirmsDelete,
    async remove(messageId, index) {
        await deleteSwipe(index, messageId, { ask: true });
    },
    async copy(copied) {
        await copyText(copied);
        toastr.info(t`Copied!`, '', { timeOut: 2000 });
    },
    reordered(messageId, current) {
        const message = chat[messageId];
        if (!message || !Number.isInteger(current)) return;
        placeAmongSiblings(messageId, { index: current, count: siblingsOf(message).count });
        void updateSwipeCounter(messageId);
    },
    greetingsChanged(card, outcome) {
        void applyServerGreetings(card.avatar, card, /** @type {{ firstMessage?: unknown } | undefined} */ (outcome)?.firstMessage ?? null);
    },
};

/**
 * Opens the message's swipe history
 * @param {number} messageId
 * @param {number} [at]
 */
export function openSwipes(messageId, at) {
    const message = chat[messageId];
    if (!canOpenSwipePickerForMessage(messageId)) {
        toastr.info(t`This message has no other swipes yet.`);
        return;
    }
    const isFirstMessage = messageId === 0;
    if (!isFirstMessage && !isStoredNodeId(message.node_id)) {
        toastr.info(t`This message isn't saved yet.`);
        return;
    }
    newUi().swipes.openMessage(messageId, isFirstMessage ? null : String(message.node_id), String(message.name ?? ''), at);
}

export function initSwipePicker() {
    /** @param {JQuery.TriggeredEvent} event */
    function onCounter(event) {
        event.preventDefault();
        event.stopPropagation();
        openSwipes(messageIdOf(event.currentTarget));
    }
    $(document).on('click', '.swipes-counter.swipe-picker-enabled, .mes_swipe_picker', onCounter);
}
