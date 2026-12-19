import { sessionHeaderValue } from './tab-session.js';
import { deviceId } from './device-id.js';

export let token;

export function setToken(value) {
    token = value;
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
        'X-CSRF-Token': token,
        'X-ST-Session': sessionHeaderValue(),
        'X-ST-Device': deviceId(),
        ...(pageContext ? { 'X-ST-Page-Macro-Context': encodeURIComponent(JSON.stringify(pageContext)) } : {}),
    };

    if (omitContentType) {
        delete headers['Content-Type'];
    }

    return headers;
}
