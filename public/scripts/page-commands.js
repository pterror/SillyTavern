import {
    canCopyMessage,
    canEditMessage,
    canShowFirstMessageInCharacterInfo,
    canStopGenerating,
    chat,
    copyMessage,
    deleteMessage,
    editMessage,
    getCurrentCharacter,
    is_send_press,
    isSwipingAllowed,
    leaveMessageEdit,
    messageEditOpen,
    messageIdOf,
    requestTextareaSend,
    setCharacterSettingsOverrides,
    showFirstMessageInCharacterInfo,
    stopGenerating,
} from '../script.js';
import { editLastMessage, shouldSendOnEnter, swipeLast } from './RossAscends-mods.js';
import { chatBoxFocused, chatBoxSuggesting, chatBoxText, focusChatBox } from './chat-box.js';
import { fieldEditOpen, handleFieldEditKey } from './character-field-editor.js';
import { loadedChatEditor } from './chat-text/editors.js';
import { EDITOR_KEYS, FORMAT_KEYS, formatCommandId } from './chat-text/format-keys.js';
import { formatTextarea } from './input-md-formatting.js';
import { t } from './i18n.js';
import { newUi } from './new-ui-page.js';
import { selected_group } from './group-chats.js';
import { Popup } from './popup.js';
import { confirmsDelete, markdownHotkeys } from './power-user.js';
import { accountStorage } from './util/AccountStorage.js';

/** @typedef {import('/ui/entry.js').Command} Command */

/** @returns {boolean} whether focus is in a field text is typed into */
function typingInField() {
    const active = document.activeElement;
    return active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement || (active instanceof HTMLElement && active.isContentEditable);
}

/** @returns {boolean} whether keys go to the chat: focus is in the chat box, or on nothing that takes them itself */
function chatHasKeys() {
    if (chatBoxFocused()) return true;
    const active = document.activeElement;
    if (active === null || active === document.body) return true;
    return !typingInField() && !(active instanceof HTMLVideoElement) && active.closest('#sheld') !== null;
}

const chatBoxEmptyFocused = () => chatBoxFocused() && chatBoxText() === '' && !chatBoxSuggesting();

/** @returns {boolean} whether the last message can be swiped from the keyboard */
function canSwipeByKey() {
    if (!isSwipingAllowed() || document.body.classList.contains('nGY2_body_scrollbar')) return false;
    if ($('#shadow_select_chat_popup').css('display') !== 'none') return false;
    return chatBoxEmptyFocused() || (chatHasKeys() && !chatBoxFocused());
}

/** @param {number} to where the chat scrolls to, in px from its top */
function scrollChat(to) {
    $('#chat').animate({ scrollTop: to }, 300);
}

async function regenerate() {
    const skipConfirmKey = 'RegenerateWithCtrlEnter';
    if (accountStorage.getItem(skipConfirmKey) !== 'true') {
        let dontAsk = false;
        const result = await Popup.show.confirm(t`Regenerate Message`, t`Are you sure you want to regenerate the latest message?`, {
            customInputs: [{ id: 'regenerateWithCtrlEnter', label: t`Don't ask again` }],
            onClose: (popup) => {
                dontAsk = Boolean(popup.inputResults.get('regenerateWithCtrlEnter') ?? false);
            },
        });
        if (!result) return;
        accountStorage.setItem(skipConfirmKey, String(dontAsk));
    }
    $('#option_regenerate').trigger('click');
    $('#options').hide();
}

/**
 * The first panel Escape closes, top down, as a function that closes it
 * @returns {(() => void) | undefined}
 */
function topPanelCloser() {
    const click = (/** @type {string} */ selector) => () => void $(selector).trigger('click');
    if ($('#dialogue_popup').is(':visible')) {
        return $('#dialogue_popup_cancel').is(':visible') ? click('#dialogue_popup_cancel') : click('#dialogue_popup_ok');
    }
    if ($('#select_chat_popup').is(':visible')) return click('#select_chat_cross');
    if ($('#dialogue_del_mes_cancel').is(':visible')) return click('#dialogue_del_mes_cancel');
    const drawers = $('.drawer-content:visible')
        .not('#left-nav-panel')
        .not('#floatingPrompt')
        .not('#cfgConfig')
        .not('#logprobsViewer')
        .not('#movingDivs > div');
    if (drawers.length) return () => void drawers.parent().find('.drawer-icon').trigger('click');
    if ($('#logprobsViewer').is(':visible')) return click('#logprobsViewerClose');
    if ($('#cfgConfig').is(':visible')) return click('#CFGClose');
    if ($('#floatingPrompt').is(':visible')) return click('#ANClose');
    const moving = $('#movingDivs > div').toArray().reverse().find(div => $(div).is(':visible'));
    if (moving) return () => void $(moving).find('.floating_panel_close, .dragClose').trigger('click');
    if ($('#left-nav-panel').is(':visible') && $('#lm_button_panel_pin').prop('checked') === false) return click('#leftNavDrawerIcon');
    if ($('.draggable').is(':visible')) return () => void $('.draggable:first').remove();
    return undefined;
}

/**
 * The message and chat actions that live in modules importing script.js, which imports this one: passed in, as
 * importing them here would make import cycles
 * @typedef {object} MessageActions
 * @property {(modifiers: { shiftKey?: boolean, altKey?: boolean }) => Promise<void>} openChatLore
 * @property {() => Promise<void>} openChatMedia
 * @property {(id: number) => boolean} canOpenSwipes
 * @property {(id: number) => void} openSwipes
 * @property {(id: number) => Promise<unknown>} bookmark
 * @property {(id: number, include: boolean) => Promise<void>} setIncluded
 * @property {(id: number) => void} attachFile
 * @property {(message: ChatMessage | undefined) => boolean} hasPrompt
 * @property {(id: number) => Promise<void>} showPrompt
 */

/**
 * The commands on a message, for the right-click menu (one message) and for keys and the palette (the message focus
 * is in). Each applies when the message's data says it does.
 * @param {() => HTMLElement | null} messageOf
 * @param {MessageActions} actions
 * @returns {Command[]}
 */
function messageCommands(messageOf, actions) {
    const category = t`Message`;
    /** @returns {number} the message's id, NaN when there is none */
    const idOf = () => {
        const message = messageOf();
        return message ? messageIdOf(message) : NaN;
    };
    /**
     * @param {string} id
     * @param {string} label
     * @param {(mesId: number) => boolean} applies
     * @param {(mesId: number) => unknown} act
     * @returns {Command}
     */
    const command = (id, label, applies, act) => ({
        id,
        label,
        category,
        when: () => applies(idOf()),
        run: () => void act(idOf()),
    });
    const exists = (/** @type {number} */ mesId) => chat[mesId] !== undefined;
    return [
        command('message.edit', t`Edit`, canEditMessage, editMessage),
        command('message.copy', t`Copy`, canCopyMessage, copyMessage),
        command('message.swipes', t`Swipe history`, actions.canOpenSwipes, actions.openSwipes),
        command('message.bookmark', t`Bookmark`, exists, actions.bookmark),
        command('message.hide', t`Exclude from prompts`, mesId => exists(mesId) && !chat[mesId].is_system, mesId => actions.setIncluded(mesId, false)),
        command('message.unhide', t`Include in prompts`, mesId => chat[mesId]?.is_system === true, mesId => actions.setIncluded(mesId, true)),
        command('message.embed', t`Attach file`, exists, actions.attachFile),
        command('message.prompt', t`Show prompt`, mesId => actions.hasPrompt(chat[mesId]), actions.showPrompt),
        command('message.greeting', t`Show in character info`, canShowFirstMessageInCharacterInfo, showFirstMessageInCharacterInfo),
        {
            ...command('message.delete', t`Delete`, mesId => exists(mesId) && !messageEditOpen(), mesId => deleteMessage(mesId, undefined, confirmsDelete())),
            className: 'command-danger',
        },
    ];
}

/** @returns {HTMLElement | null} the message focus is in */
function focusedMessage() {
    const found = document.activeElement?.closest('#chat .mes');
    return found instanceof HTMLElement ? found : null;
}

/**
 * Opens the right-click menu on a message
 * @param {HTMLElement} message
 * @param {{ getBoundingClientRect: () => DOMRect }} anchor
 * @param {MessageActions} actions
 */
function openMessageMenu(message, anchor, actions) {
    newUi().commands.openMenu(anchor, messageCommands(() => message, actions));
}

/**
 * Opens the right-click menu on the message under the pointer, at the pointer
 * @param {Event} event
 * @param {MessageActions} actions
 * @returns {boolean} whether it opened, so a click elsewhere keeps the browser's menu
 */
function openMessageMenuAtPointer(event, actions) {
    if (!(event instanceof MouseEvent) || !(event.target instanceof Element)) return false;
    const message = event.target.closest('#chat .mes');
    if (!(message instanceof HTMLElement)) return false;
    // A selection in the message keeps the browser's menu, for copying it
    if (String(window.getSelection() ?? '') !== '' && message.contains(window.getSelection()?.anchorNode ?? null)) return false;
    openMessageMenu(message, { getBoundingClientRect: () => new DOMRect(event.clientX, event.clientY, 0, 0) }, actions);
    return true;
}

/** @returns {HTMLTextAreaElement | null} a plain text box that takes formatting keys (`mdHotkeys`) with focus */
function focusedTextarea() {
    const at = document.activeElement;
    return at instanceof HTMLTextAreaElement && at.classList.contains('mdHotkeys') ? at : null;
}

/**
 * The formatting commands, run on the editor (or plain text box) that has focus
 * @returns {Command[]}
 */
function formatCommands() {
    const category = t`Formatting`;
    return FORMAT_KEYS.map(key => {
        const allowed = () => !key.hotkeys || markdownHotkeys();
        return {
            id: formatCommandId(key.id),
            label: key.label(t),
            category,
            keys: [key.keys],
            typing: true,
            when: () => allowed() && ((loadedChatEditor()?.focusedTool(key.id) ?? null) !== null || (key.hotkeys && focusedTextarea() !== null)),
            run: () => {
                const focused = loadedChatEditor()?.focusedTool(key.id);
                if (focused) return focused.tool.run(focused.view);
                const textarea = focusedTextarea();
                return textarea ? formatTextarea(textarea, /** @type {Parameters<typeof formatTextarea>[1]} */ (key.id)) : false;
            },
        };
    });
}

/**
 * The editor's other actions (find, select, how a paste is kept), run on the editor that has focus
 * @returns {Command[]}
 */
function editorCommands() {
    const category = t`Formatting`;
    return EDITOR_KEYS.map(key => ({
        id: key.command,
        label: key.label(t),
        category,
        keys: key.keys,
        typing: true,
        when: () => {
            const focused = loadedChatEditor()?.focusedTool(key.id) ?? null;
            return focused !== null && focused.tool.applies?.(focused.view.state) !== false;
        },
        run: () => {
            const focused = loadedChatEditor()?.focusedTool(key.id);
            return focused ? focused.tool.run(focused.view) : false;
        },
    }));
}

/**
 * Registers the page's commands: the chat's, the message's, a character field's and formatting
 * @param {MessageActions} actions
 */
export function registerPageCommands(actions) {
    const commands = newUi().commands;
    const chatCategory = t`Chat`;
    const editing = t`Editing`;
    const panels = t`Panels`;
    commands.register([...formatCommands(), ...editorCommands()], { capture: true });
    // Before the chat box's own keys, which take Enter and the arrows; Escape is left to them first
    commands.register([
        {
            id: 'characterField.save',
            label: t`Save the character field`,
            category: editing,
            keys: ['$mod+Enter'],
            typing: true,
            when: fieldEditOpen,
            run: () => handleFieldEditKey('confirm'),
        },
        {
            id: 'message.acceptEdit',
            label: t`Save the message edit`,
            category: editing,
            keys: ['$mod+Enter'],
            typing: true,
            when: () => $('.mes_edit_done:visible, .mes_reasoning_edit_done:visible').length > 0
                && (!typingInField() || document.activeElement?.closest('.mes_editor, .reasoning_editor, #chat_box') !== null),
            run: () => {
                const done = $('.mes_edit_done:visible');
                focusChatBox();
                (done.length ? done : $('.mes_reasoning_edit_done:visible')).first().trigger('click');
            },
        },
        {
            id: 'chat.regenerate',
            label: t`Regenerate the last reply`,
            category: chatCategory,
            keys: ['$mod+Enter'],
            typing: true,
            when: () => !is_send_press && chatHasKeys() && chatBoxText() === '',
            run: () => void regenerate(),
        },
        {
            id: 'chat.send',
            label: t`Send message`,
            category: chatCategory,
            keys: ['Enter', '$mod+Enter'],
            typing: true,
            when: () => chatBoxFocused() && !chatBoxSuggesting() && shouldSendOnEnter(),
            run: () => void requestTextareaSend('enter'),
        },
        {
            id: 'chat.editLast',
            label: t`Edit last message`,
            category: chatCategory,
            keys: ['ArrowUp'],
            typing: true,
            when: chatBoxEmptyFocused,
            run: () => editLastMessage(false),
        },
        {
            id: 'chat.editLastOwn',
            label: t`Edit your last message`,
            category: chatCategory,
            keys: ['ctrl+ArrowUp'],
            typing: true,
            when: chatBoxEmptyFocused,
            run: () => editLastMessage(true),
        },
        {
            id: 'chat.swipeLeft',
            label: t`Swipe left`,
            category: chatCategory,
            keys: ['ArrowLeft'],
            typing: true,
            when: canSwipeByKey,
            run: event => swipeLast('left', event instanceof KeyboardEvent && event.repeat),
        },
        {
            id: 'chat.swipeRight',
            label: t`Swipe right`,
            category: chatCategory,
            keys: ['ArrowRight'],
            typing: true,
            when: canSwipeByKey,
            run: event => swipeLast('right', event instanceof KeyboardEvent && event.repeat),
        },
        {
            id: 'chat.continue',
            label: t`Continue the last reply`,
            category: chatCategory,
            keys: ['alt+Enter'],
            typing: true,
            when: () => !is_send_press && chatHasKeys(),
            run: () => void $('#option_continue').trigger('click'),
        },
        {
            id: 'chat.toContext',
            label: t`Scroll to the context line`,
            category: chatCategory,
            keys: ['ctrl+shift+ArrowUp'],
            typing: true,
            run: () => {
                const line = $('.lastInContext');
                if (line.length === 0) {
                    toastr.warning(t`Context line not found, send a message first!`);
                    return;
                }
                const chatBox = $('#chat');
                scrollChat(line.offset().top - chatBox.offset().top + chatBox.scrollTop());
            },
        },
        {
            id: 'chat.toBottom',
            label: t`Scroll to the bottom`,
            category: chatCategory,
            keys: ['ctrl+shift+ArrowDown'],
            typing: true,
            run: () => scrollChat($('#chat').prop('scrollHeight')),
        },
    ], { capture: true });
    commands.register([
        {
            id: 'characterField.leave',
            label: t`Stop editing the character field`,
            category: editing,
            keys: ['Escape'],
            typing: true,
            when: fieldEditOpen,
            run: () => handleFieldEditKey('escape'),
        },
        {
            id: 'message.leaveEdit',
            label: t`Stop editing the message`,
            category: editing,
            keys: ['Escape'],
            typing: true,
            when: messageEditOpen,
            run: () => leaveMessageEdit(),
        },
        {
            id: 'chat.stop',
            label: t`Stop generating`,
            category: chatCategory,
            keys: ['Escape'],
            typing: true,
            when: canStopGenerating,
            run: () => stopGenerating(),
        },
        {
            id: 'panel.close',
            label: t`Close the top panel`,
            category: panels,
            keys: ['Escape'],
            typing: true,
            when: () => !messageEditOpen() && !canStopGenerating() && topPanelCloser() !== undefined,
            run: () => topPanelCloser()?.(),
        },
        {
            id: 'message.menu',
            label: t`Message actions`,
            category: t`Message`,
            keys: ['shift+F10'],
            when: () => focusedMessage() !== null,
            run: () => {
                const message = focusedMessage();
                if (message) openMessageMenu(message, message, actions);
            },
        },
        {
            id: 'message.menuAtPointer',
            label: t`Message actions at the pointer`,
            category: t`Message`,
            mouse: ['RightClick'],
            hidden: true,
            run: event => openMessageMenuAtPointer(event, actions),
        },
        ...messageCommands(focusedMessage, actions),
    ]);
    commands.register(mainMenuCommands(actions));
}

const characterChatOpen = () => !selected_group && typeof getCurrentCharacter()?.avatar === 'string';

/**
 * The chat's menu, the button left of the chat box (`Command.menus`, menu `main`). Each item runs what the old menu's
 * link (`#options`, hidden) runs, or acts on the open chat, as it is when the item runs.
 * @param {MessageActions} actions
 */
function mainMenuCommands(actions) {
    const chatCategory = t`Chat`;
    const link = (/** @type {string} */ id) => () => void $(`#${id}`).trigger('click');
    /**
     * @param {string} group
     * @param {number} order
     */
    const main = (group, order) => [{ menu: 'main', group, order }];
    return [
        // A group chat's group has no editor page yet
        {
            id: 'chat.editCharacter',
            label: t`Edit character`,
            category: chatCategory,
            icon: 'fa-user-pen',
            menus: main('0-character', 1),
            when: characterChatOpen,
            run: (event) => {
                const avatar = getCurrentCharacter()?.avatar;
                if (typeof avatar !== 'string') return;
                void newUi().characterEditor.open(avatar, event).then((error) => {
                    if (error !== null) toastr.warning(error);
                });
            },
        },
        {
            id: 'chat.authorsNote',
            label: t`Author's Note`,
            category: chatCategory,
            icon: 'fa-note-sticky',
            menus: main('1-panels', 1),
            run: link('option_toggle_AN'),
        },
        {
            id: 'chat.cfg',
            label: t`CFG Scale`,
            category: chatCategory,
            icon: 'fa-scale-balanced',
            menus: main('1-panels', 2),
            run: link('option_toggle_CFG'),
        },
        {
            id: 'chat.logprobs',
            label: t`Token Probabilities`,
            category: chatCategory,
            icon: 'fa-pie-chart',
            menus: main('1-panels', 3),
            run: link('option_toggle_logprobs'),
        },
        {
            id: 'chat.convertToGroup',
            label: t`Convert to group`,
            category: chatCategory,
            icon: 'fa-people-arrows',
            menus: main('1-panels', 4),
            // As the old menu offered it: out of a group's chat (`showBookmarksButtons`)
            when: () => !selected_group,
            run: link('option_convert_to_group'),
        },
        {
            id: 'chat.bookmarks',
            label: t`Bookmarks`,
            category: chatCategory,
            icon: 'fa-address-book',
            menus: main('2-chat', 1),
            run: link('option_select_chat'),
        },
        {
            id: 'chat.lore',
            label: t`Chat lore`,
            category: chatCategory,
            icon: 'fa-passport',
            menus: main('2-chat', 2),
            when: () => Boolean(selected_group) || characterChatOpen(),
            run: (event) => void actions.openChatLore(/** @type {Partial<MouseEvent>} */ (event)),
        },
        // A group's chat has these in the group's connections
        {
            id: 'chat.overrides',
            label: t`Chat overrides`,
            category: chatCategory,
            icon: 'fa-scroll',
            menus: main('2-chat', 3),
            when: characterChatOpen,
            run: () => void setCharacterSettingsOverrides(),
        },
        {
            id: 'chat.externalMedia',
            label: t`External media`,
            category: chatCategory,
            icon: 'fa-link',
            menus: main('2-chat', 4),
            when: characterChatOpen,
            run: () => void actions.openChatMedia(),
        },
        {
            id: 'chat.deleteMessages',
            label: t`Delete messages`,
            category: chatCategory,
            icon: 'fa-trash-can',
            className: 'command-danger',
            menus: main('3-reply', 1),
            run: link('option_delete_mes'),
        },
        // The menu's way to `chat.regenerate`, which runs from its key only with no text typed
        {
            id: 'chat.regenerateFromMenu',
            label: t`Regenerate`,
            category: chatCategory,
            icon: 'fa-repeat',
            hidden: true,
            menus: main('3-reply', 2),
            run: link('option_regenerate'),
        },
        {
            id: 'chat.impersonate',
            label: t`Impersonate`,
            category: chatCategory,
            icon: 'fa-user-secret',
            menus: main('3-reply', 3),
            run: link('option_impersonate'),
        },
        // The menu's way to `chat.continue`, offered whether or not the chat has keys to continue
        {
            id: 'chat.continueFromMenu',
            label: t`Continue`,
            category: chatCategory,
            icon: 'fa-arrow-right',
            hidden: true,
            menus: main('3-reply', 4),
            run: link('option_continue'),
        },
        {
            id: 'chat.previewPrompt',
            label: t`Preview Prompt`,
            category: chatCategory,
            icon: 'fa-magnifying-glass',
            menus: main('3-reply', 5),
            run: link('option_preview_prompt'),
        },
        {
            id: 'help.open',
            label: t`Help`,
            category: t`General`,
            icon: 'fa-circle-question',
            menus: main('4-help', 1),
            run: link('option_help'),
        },
    ];
}
