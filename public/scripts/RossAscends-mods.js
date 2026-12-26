import { setChatBoxPlaceholder } from './chat-box.js';
import { initChatPin } from './chat-pin.js';
import { t } from './i18n.js';
import { eventSource, event_types } from './events.js';
import { Bowser } from '../lib.js';

import {
    online_status,
    is_send_press,
    isSwipingAllowed,
    canEditMessage,
    editMessage,
    messageIdOf,
} from '../script.js';
import { setActiveCharacter, setActiveGroup } from './app-selection-state.js';

import {
    send_on_enter_options,
    sendOnEnter,
} from './power-user.js';

import { debounce } from './utils.js';
import { debounce_timeout, SWIPE_SOURCE } from './constants.js';

import { Popup } from './popup.js';


const observerConfig = { childList: true, subtree: true };
const checkStatusDebounced = debounce(RA_checkOnlineStatus, debounce_timeout.short);

// eslint-disable-next-line no-restricted-syntax -- legacy observer, predates the rule
const observer = new MutationObserver(function (mutations) {
    mutations.forEach(function (mutation) {
        if (!(mutation.target instanceof HTMLElement)) {
            return;
        }
        if (mutation.target.classList.contains('mes_text')) {
            for (const element of mutation.target.getElementsByTagName('math')) {
                element.childNodes.forEach(function (child) {
                    if (child.nodeType === Node.TEXT_NODE) {
                        child.textContent = '';
                    }
                });
            }
        }
    });
});

observer.observe(document.documentElement, observerConfig);


var parsedUA = null;

export function getParsedUA() {
    if (!parsedUA) {
        try {
            parsedUA = Bowser.parse(navigator.userAgent);
        } catch {
            // In case the user agent is an empty string or Bowser can't parse it for some other reason
        }
    }

    return parsedUA;
}

export function isMobile() {
    const mobileTypes = ['mobile', 'tablet'];

    return mobileTypes.includes(getParsedUA()?.platform?.type);
}

export function shouldSendOnEnter() {
    switch (sendOnEnter()) {
        case send_on_enter_options.DISABLED:
            return false;
        case send_on_enter_options.AUTO:
            return !isMobile();
        case send_on_enter_options.ENABLED:
            return true;
    }
}

/**
 * Opens the editor on the last message, or with `own`, on the last user message.
 * @param {boolean} own
 * @returns {boolean} whether an editable message was found
 */
export function editLastMessage(own) {
    if ($('#shadow_select_chat_popup').css('display') !== 'none') return false;
    /** @param {Element | undefined | null} message */
    const edit = message => {
        const id = message ? messageIdOf(message) : NaN;
        if (!canEditMessage(id)) return false;
        void editMessage(id);
        return true;
    };
    if (own) {
        if (!($('.swipe_right:last').css('display') === 'flex' || $('.last_mes').attr('is_system') === 'true')) return false;
        const mine = document.querySelectorAll('#chat .mes[is_user="true"]');
        return edit(mine[mine.length - 1]);
    }
    if (!$('.last_mes .mes_buttons').is(':visible')) return false;
    return edit(document.querySelector('#chat .last_mes'));
}

/**
 * @param {'left' | 'right'} side
 * @param {boolean} repeated
 * @returns {boolean} whether the last message was swiped
 */
export function swipeLast(side, repeated) {
    if (!isSwipingAllowed() || document.body.classList.contains('nGY2_body_scrollbar') || $('#shadow_select_chat_popup').css('display') !== 'none') return false;
    $(`.swipe_${side}:last`).trigger('click', { source: SWIPE_SOURCE.KEYBOARD, repeated });
    return true;
}


export function getMessageTimeStamp(timestamp = Date.now()) {
    const date = new Date(timestamp);
    return date.toISOString();
}


//changes input bar and send button display depending on connection status
function RA_checkOnlineStatus() {
    if (online_status == 'no_connection') {
        setChatBoxPlaceholder(t`Not connected to API!`);
        $('#send_form').addClass('no-connection');
        $('#send_but').addClass('displayNone');
        $('#mes_continue').addClass('displayNone');
        $('#mes_impersonate').addClass('displayNone');
        $('#API-status-top').removeClass('fa-plug');
        $('#API-status-top').addClass('fa-plug-circle-exclamation redOverlayGlow');
    } else {
        if (online_status !== undefined && online_status !== 'no_connection') {
            setChatBoxPlaceholder(t`Type a message, or /? for help`);
            $('#send_form').removeClass('no-connection');
            $('#API-status-top').removeClass('fa-plug-circle-exclamation redOverlayGlow');
            $('#API-status-top').addClass('fa-plug');

            if (!is_send_press) {
                $('#send_but').removeClass('displayNone');
                $('#mes_continue').removeClass('displayNone');
                $('#mes_impersonate').removeClass('displayNone');
            }
        }
    }
}


/**
 * Makes a floating panel draggable by the `.drag-grabber` in its `#<id>header`, clamped to the viewport. The
 * position isn't saved.
 * @param {JQuery<HTMLElement>} $elmnt
 */
export function dragElement($elmnt) {
    const elmntName = $elmnt.attr('id');
    const $elmntHeader = $(`#${$.escapeSelector(elmntName)}header`);
    let lastX = 0, lastY = 0;

    function elementDrag(e) {
        e.preventDefault();
        const dx = e.clientX - lastX;
        const dy = e.clientY - lastY;
        lastX = e.clientX;
        lastY = e.clientY;
        const offset = $elmnt.offset();
        const left = Math.min(Math.max(0, offset.left + dx), window.innerWidth - $elmnt.outerWidth());
        const top = Math.min(Math.max(0, offset.top + dy), window.innerHeight - $elmnt.outerHeight());
        $elmnt.css({ left: `${left}px`, top: `${top}px`, margin: 'unset' });
        $elmnt.attr('data-dragged', 'true');
    }

    function closeDragElement() {
        $(document).off('mouseup', closeDragElement);
        $(document).off('mousemove', elementDrag);
        $elmnt.attr('data-dragged', 'false');
    }

    $elmntHeader.off('mousedown').on('mousedown', (e) => {
        if (!$(e.target).hasClass('drag-grabber')) return;
        e.preventDefault();
        lastX = e.clientX;
        lastY = e.clientY;
        $(document).on('mouseup', closeDragElement);
        $(document).on('mousemove', elementDrag);
    });
}

const chatBlock = document.getElementById('chat');

export function initRossMods() {
    checkStatusDebounced();
    eventSource.on(event_types.ONLINE_STATUS_CHANGED, () => checkStatusDebounced());

    $(document).on('click', '.character_select', function () {
        const characterId = $(this).attr('data-avatar');
        setActiveCharacter(characterId);
        setActiveGroup(null);
    });

    $(document).on('click', '.group_select', function () {
        const groupId = $(this).attr('data-grid');
        setActiveCharacter(null);
        setActiveGroup(groupId);
    });

    initChatPin(chatBlock);


    // Swipe gestures (see: https://www.npmjs.com/package/swiped-events)
    document.addEventListener('swiped-left', function (e) {
        if (Popup.util.isPopupOpen()) {
            return;
        }
        if (!$(e.target).closest('#sheld').length) {
            return;
        }
        if ($('.mes_editor').length) {
            return;
        }
        var swipeTargetMes = $(e.target).closest('.mes');
        if (swipeTargetMes.length) {
            var SwipeButR = swipeTargetMes.find('.swipe_right');
            if (SwipeButR.is(':visible')) {
                SwipeButR.trigger('click');
            }
        }
    });
    document.addEventListener('swiped-right', function (e) {
        if (Popup.util.isPopupOpen()) {
            return;
        }
        if (!$(e.target).closest('#sheld').length) {
            return;
        }
        if ($('.mes_editor').length) {
            return;
        }
        var swipeTargetMes = $(e.target).closest('.mes');
        if (swipeTargetMes.length) {
            var SwipeButL = swipeTargetMes.find('.swipe_left');
            if (SwipeButL.is(':visible')) {
                SwipeButL.trigger('click');
            }
        }
    });
}
