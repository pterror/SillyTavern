import { eventSource, event_types } from './events.js';
import { Bowser } from '../lib.js';

import { online_status } from '../script.js';
import { setActiveCharacter } from './app-selection-state.js';

import {
    send_on_enter_options,
    sendOnEnter,
} from './power-user.js';

import { debounce } from './utils.js';
import { debounce_timeout } from './constants.js';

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

//changes the connection icon in the top bar depending on connection status
function RA_checkOnlineStatus() {
    if (online_status == 'no_connection') {
        $('#API-status-top').removeClass('fa-plug');
        $('#API-status-top').addClass('fa-plug-circle-exclamation redOverlayGlow');
    } else {
        if (online_status !== undefined && online_status !== 'no_connection') {
            $('#API-status-top').removeClass('fa-plug-circle-exclamation redOverlayGlow');
            $('#API-status-top').addClass('fa-plug');
        }
    }
}

export function initRossMods() {
    checkStatusDebounced();
    eventSource.on(event_types.ONLINE_STATUS_CHANGED, () => checkStatusDebounced());

    $(document).on('click', '.character_select', function () {
        setActiveCharacter($(this).attr('data-avatar'));
    });
}
