import { getRequestHeaders } from './request-headers.js';
import { PageOutdatedError, isPageOutdated } from './asset-url.js';

/**
 * What became of asking the server to move the chat to another alternative. `rejected` is the server's `reason` for a
 * refusal it explains (409), with the rest of what it answered (`refusal`), 'outdated' when the server serves a newer
 * page than this one, or 'error' when it failed otherwise.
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
        console.warn(`[switch] ${path} could not be reached:`, error);
        return { unreachable: true };
    }
    const chatMove = await response.json().catch(() => null);
    if (response.ok && chatMove !== null) return { chatMove };
    console.warn(`[switch] ${path} responded ${response.status}:`, chatMove);
    if (response.status === 409 && typeof chatMove?.reason === 'string') return { rejected: chatMove.reason, refusal: chatMove };
    if (isPageOutdated()) return { rejected: 'outdated' };
    return { rejected: 'error' };
}
