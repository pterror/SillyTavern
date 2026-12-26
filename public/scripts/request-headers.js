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

/** @type {() => Record<string, unknown> | null} */
let pageMacroContext = () => null;

/**
 * @param {() => Record<string, unknown> | null} getPageContext page values that macros read; sent on every request as
 *   `X-ST-Page-Macro-Context` so the server expands macros the same way the page does
 */
export function setMacroContextHeader(getPageContext) {
    pageMacroContext = getPageContext;
}

export function getRequestHeaders({ omitContentType = false } = {}) {
    const pageContext = pageMacroContext();
    const headers = {
        'Content-Type': 'application/json',
        ...connected.session.headers(actingSession()),
        ...(pageContext ? { 'X-ST-Page-Macro-Context': encodeURIComponent(JSON.stringify(pageContext)) } : {}),
    };

    if (omitContentType) {
        delete headers['Content-Type'];
    }

    return headers;
}
