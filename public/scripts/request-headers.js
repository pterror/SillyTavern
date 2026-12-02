import { sessionHeaderValue } from './tab-session.js';
import { deviceId } from './device-id.js';
import { userActing } from './user-acting.js';

export let token;

export function setToken(value) {
    token = value;
}

/** @type {() => Record<string, unknown> | null} */
let pageMacroContext = () => null;

/**
 * @param {() => Record<string, unknown> | null} getPageContext what the page knows that macros read, which every request
 *   carries so that messages it is answered with are filled in as the page would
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
        ...(userActing() ? { 'X-ST-Tab-Use': '1' } : {}),
        ...(pageContext ? { 'X-ST-Page-Macro-Context': encodeURIComponent(JSON.stringify(pageContext)) } : {}),
    };

    if (omitContentType) {
        delete headers['Content-Type'];
    }

    return headers;
}
