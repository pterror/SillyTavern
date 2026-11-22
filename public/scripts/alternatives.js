import { SWIPE_DIRECTION, SWIPE_SOURCE } from './constants.js';
import { t } from './i18n.js';
import { power_user } from './power-user.js';
import { getTokenizerState } from './tokenizers.js';
import { copyText, timestampToMoment } from './utils.js';
import { alternativeEditor, alternativeReader, chatMacroValues } from './message-text.js';
import { MacroValues, speakerScope, takeScopeMacroValues } from './macro-values.js';
import { macroAuthorshipFrom } from './text-authorship.js';
import { isStoredNodeId } from './node-identity.js';
import { newUi } from './new-ui-page.js';
import { editPosition } from './chat-text/surface.js';
import { SlashCommand } from './slash-commands/SlashCommand.js';
import { SlashCommandParser } from './slash-commands/SlashCommandParser.js';
import { ARGUMENT_TYPE, SlashCommandArgument, SlashCommandNamedArgument } from './slash-commands/SlashCommandArgument.js';
import { applyServerGreetings, deleteSwipe, ensureSwipes, isMessageSwipeable, isSwipingAllowed, messageIdOf, swipe, syncMesToSwipe, updateSwipeCounter } from '/script.js';
import { updateMessage } from './chat-store.js';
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
    if (ensureSwipes(message)) {
        syncMesToSwipe(messageId);
    }
    return Boolean(message.swipes?.length > 1 && !message.extra?.isSmallSys && message.extra?.swipeable !== false);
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
 * @param {number} index
 */
async function go(messageId, index) {
    const message = chat[messageId];
    if (!message) return;
    const currentSwipeId = Number(message.swipe_id ?? 0);
    if (index === currentSwipeId) return;
    const direction = index > currentSwipeId ? SWIPE_DIRECTION.RIGHT : SWIPE_DIRECTION.LEFT;
    await swipe(null, direction, { source: SWIPE_SOURCE.SWIPE_PICKER, forceMesId: messageId, forceSwipeId: index });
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

/** @type {import('/ui/entry.js').StartOptions['alternatives']} */
export const alternativesOldPage = {
    reader(host, item, _messageId, card) {
        return alternativeReader({ host, name: item.name, isUser: item.role === 'user', values: itemValues(item, card), authorship: macroAuthorshipFrom(item.authorship) });
    },
    editor(host, item, _messageId, card, text, changed) {
        return alternativeEditor({ host, name: item.name, isUser: item.role === 'user', values: itemValues(item, card), authorship: macroAuthorshipFrom(item.authorship), text, changed });
    },
    date: value => timestampToMoment(value).format('lll'),
    tokenizer: () => getTokenizerState(),
    cantGo,
    go,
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
        if (!message || !Array.isArray(message.swipes) || !Number.isInteger(current)) return;
        const at = message.swipe_id ?? 0;
        const swipes = new Array(message.swipes.length);
        const swipeInfo = new Array(message.swipes.length).fill(null);
        swipes[current] = message.swipes[at];
        swipeInfo[current] = message.swipe_info?.[at] ?? null;
        updateMessage(messageId, { swipes, swipe_info: swipeInfo, swipe_id: current });
        void updateSwipeCounter(messageId);
    },
    greetingsChanged(card, answer) {
        void applyServerGreetings(card.avatar, card, /** @type {{ opening?: unknown } | undefined} */ (answer)?.opening ?? null);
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
export function openAlternatives(messageId, at) {
    const message = chat[messageId];
    if (!canOpenSwipePickerForMessage(messageId)) {
        toastr.info(t`This message has no other swipes yet.`);
        return;
    }
    const opening = messageId === 0;
    if (!opening && !isStoredNodeId(message.node_id)) {
        toastr.info(t`This message isn't saved yet.`);
        return;
    }
    newUi().alternatives.openMessage(messageId, opening ? null : String(message.node_id), String(message.name ?? ''), at);
}

export function initSwipePicker() {
    /** @param {JQuery.TriggeredEvent} event */
    function onCounter(event) {
        event.preventDefault();
        event.stopPropagation();
        openAlternatives(messageIdOf(event.currentTarget));
    }
    $(document).on('click', '.swipes-counter.swipe-picker-enabled, .mes_swipe_picker', onCounter);

    SlashCommandParser.addCommandObject(SlashCommand.fromProps({
        name: 'swipe-go',
        callback: async (args, value) => {
            const messageId = args.message === undefined || args.message === '' ? chat.length - 1 : Number(args.message);
            const number = Number(value);
            const message = chat[messageId];
            if (!message || !Number.isInteger(number) || number < 1 || number > (message.swipes?.length ?? 1)) {
                toastr.warning(t`No such swipe.`);
                return '';
            }
            const why = cantGo(messageId);
            if (why) {
                toastr.warning(why);
                return '';
            }
            await go(messageId, number - 1);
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
