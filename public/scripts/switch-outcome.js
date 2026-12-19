import { getRequestHeaders } from './request-headers.js';
import { PageOutdatedError, isPageOutdated } from './asset-url.js';

/**
 * Result of a chat switch request. `rejected` is the 409 body's `reason` (full body in `refusal`), 'outdated' when
 * the server serves a newer page, or 'error' otherwise.
 * @typedef {{ chatMove: any } | { rejected: string, refusal?: any } | { unreachable: true }} SwitchOutcome
 */

/**
 * @param {string} path
 * @param {object} body
 * @returns {Promise<SwitchOutcome>}
 */
export async function askSwitch(path, body) {
    /** @type {Response} */
    let response;
    try {
        response = await fetch(path, { method: 'POST', headers: getRequestHeaders(), body: JSON.stringify(body) });
    } catch (error) {
        if (error instanceof PageOutdatedError) return { rejected: 'outdated' };
        console.warn(`[switch] ${path}: fetch failed`, error);
        return { unreachable: true };
    }
    const chatMove = await response.json().catch(() => null);
    if (response.ok && chatMove !== null) return { chatMove };
    console.warn(`[switch] ${path}: HTTP ${response.status}`, chatMove);
    if (response.status === 409 && typeof chatMove?.reason === 'string') return { rejected: chatMove.reason, refusal: chatMove };
    if (isPageOutdated()) return { rejected: 'outdated' };
    return { rejected: 'error' };
}
