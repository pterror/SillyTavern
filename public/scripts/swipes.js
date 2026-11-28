import { SWIPE_DIRECTION, SWIPE_SOURCE } from './constants.js';
import { t } from './i18n.js';
import { power_user } from './power-user.js';
import { getTokenizerState } from './tokenizers.js';
import { copyText, timestampToMoment } from './utils.js';
import { swipeEditor, swipeReader, chatMacroValues } from './message-text.js';
import { MacroValues, speakerScope, takeScopeMacroValues } from './macro-values.js';
import { macroAuthorshipFrom } from './text-authorship.js';
import { isStoredNodeId } from './node-identity.js';
import { newUi } from './new-ui-page.js';
import { editPosition } from './chat-text/surface.js';
import { SlashCommand } from './slash-commands/SlashCommand.js';
import { SlashCommandParser } from './slash-commands/SlashCommandParser.js';
import { ARGUMENT_TYPE, SlashCommandArgument, SlashCommandNamedArgument } from './slash-commands/SlashCommandArgument.js';
import { applyServerGreetings, deleteSwipe, isMessageSwipeable, isSwipingAllowed, messageIdOf, swipe, updateSwipeCounter } from '/script.js';
import { currentChatOwner, placeAmongSiblings, siblingsOf } from './chat-store.js';
import { heldSibling, nameOf } from './near-siblings.js';
import { siblingNameAt } from './node-navigation.js';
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
 * @returns {string|null}
 */
function cantGo(messageId) {
    if (!isSwipingAllowed()) return t`The chat can't change its messages now (a reply is being written).`;
    if (!isMessageSwipeable(messageId, chat[messageId])) return t`This message can't be swiped now (a message above it is being edited).`;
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
 * @param {{ node_id: string } | { greeting_id: number, avatar: string }} to a sibling of it, as `nameOf` names it
 */
async function go(messageId, to) {
    const message = chat[messageId];
    const owner = currentChatOwner();
    if (!message || !owner || JSON.stringify(nameOf(owner, message)) === JSON.stringify(to)) return;
    const index = heldSibling(owner, message, to)?.sibling.sibling_index;
    const direction = Number.isInteger(index) && index < siblingsOf(message).index ? SWIPE_DIRECTION.LEFT : SWIPE_DIRECTION.RIGHT;
    await swipe(null, direction, { source: SWIPE_SOURCE.SWIPE_PICKER, forceMesId: messageId, forceSibling: to });
}

/**
 * The values of a listed alternative's macros: its speaker's, with the persona it was written with, in the card the
 * list is of, or in the open chat; the item came with those it draws
 * @param {{ name: string, role: string, macros: Record<string, string | null> | null, authorship: { persona: string | null } | null }} item
 * @param {string | null} card
 * @returns {MacroValues}
 */
function itemValues(item, card) {
    const speaker = item.role === 'user' ? null : item.name;
    const persona = item.authorship?.persona ?? null;
    const values = card === null ? chatMacroValues(speaker, persona) : new MacroValues(() => speakerScope({ avatar_url: card }, speaker, persona));
    takeScopeMacroValues(values.scope(), item.macros);
    return values;
}

/** @type {import('/ui/entry.js').StartOptions['swipes']} */
export const swipesOldPage = {
    reader(host, item, _messageId, card) {
        return swipeReader({ host, name: item.name, isUser: item.role === 'user', values: itemValues(item, card), authorship: macroAuthorshipFrom(item.authorship) });
    },
    editor(host, item, _messageId, card, text, changed) {
        return swipeEditor({ host, name: item.name, isUser: item.role === 'user', values: itemValues(item, card), authorship: macroAuthorshipFrom(item.authorship), text, changed });
    },
    date: value => timestampToMoment(value).format('lll'),
    tokenizer: () => getTokenizerState(),
    cantGo,
    async go(messageId, to) {
        if (to.nodeId !== null) await go(messageId, { node_id: to.nodeId });
        else if (to.card !== null) await go(messageId, { greeting_id: to.card.id, avatar: to.card.avatar });
    },
    confirmRemove: () => power_user.confirm_message_delete,
    async remove(messageId, index) {
        await deleteSwipe(index, messageId, { ask: true });
    },
    async copy(text) {
        await copyText(text);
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
    editAt(event, rendered) {
        return editPosition(event, rendered, power_user.click_to_edit);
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

    SlashCommandParser.addCommandObject(SlashCommand.fromProps({
        name: 'swipe-go',
        callback: async (args, value) => {
            const messageId = args.message === undefined || args.message === '' ? chat.length - 1 : Number(args.message);
            const number = Number(value);
            const message = chat[messageId];
            if (!message || !Number.isInteger(number) || number < 1 || number > siblingsOf(message).count) {
                toastr.warning(t`No such swipe.`);
                return '';
            }
            const why = cantGo(messageId);
            if (why) {
                toastr.warning(why);
                return '';
            }
            const to = await siblingNameAt(messageId, number - 1);
            if (to === null) {
                toastr.warning(t`No such swipe.`);
                return '';
            }
            await go(messageId, to);
            return '';
        },
        namedArgumentList: [
            SlashCommandNamedArgument.fromProps({
                name: 'message',
                description: 'The message (its id); the last one when not given.',
                typeList: [ARGUMENT_TYPE.NUMBER],
            }),
        ],
        unnamedArgumentList: [
            SlashCommandArgument.fromProps({
                description: 'Which swipe (its number, from 1)',
                typeList: [ARGUMENT_TYPE.NUMBER],
                isRequired: true,
            }),
        ],
        helpString: 'The chat goes to that swipe of a message, as Go in its list of swipes does.',
    }));
}
