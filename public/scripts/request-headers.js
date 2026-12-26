import { newUi, newUiStarted } from './new-ui-page.js';

/** @type {import('/ui/entry.js').Connected} set by `script.js` before anything is asked of the server */
export let connected;

/** @param {import('/ui/entry.js').Connected} started */
export function setConnected(started) {
    connected = started;
}

/** @returns {string} the session of the tab with messages active last, else the window's */
export function actingSession() {
    return newUiStarted() ? newUi().acting() : connected.session.lastChat() ?? connected.session.home();
}

export function getRequestHeaders({ omitContentType = false } = {}) {
    const headers = {
        'Content-Type': 'application/json',
        ...connected.session.headers(actingSession()),
    };

    if (omitContentType) {
        delete headers['Content-Type'];
    }

    return headers;
}
