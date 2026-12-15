import { getRequestHeaders } from './request-headers.js';

/**
 * @typedef {{ keys: Record<string, any>, expectedHashes: Record<string, number> }} SettingsChanges
 * @typedef {object} SettingsCarrier the page's settings changes the server hasn't been sent, which a request the server
 *   answers from the settings carries, so it is answered from the settings as the page has them
 * @property {() => SettingsChanges | undefined} take
 * @property {(saved: any, sent: Record<string, any>) => Promise<void>} saved
 * @property {(conflictingKeys?: string[]) => Promise<void>} conflicted
 * @property {(changes: SettingsChanges) => void} returned
 */

/** @type {SettingsCarrier} */
let carrier = { take: () => undefined, saved: async () => {}, conflicted: async () => {}, returned: () => {} };

/**
 * @param {SettingsCarrier} given
 */
export function setSettingsCarrier(given) {
    carrier = given;
}

/**
 * @returns {SettingsCarrier}
 */
export function settingsCarrier() {
    return carrier;
}

/**
 * @param {Response} response
 * @returns {any} the answer to the settings changes a request carried, which the server names in a header
 */
export function settingsSavedOf(response) {
    const header = response.headers.get('X-ST-Settings-Saved');
    if (!header) return null;
    try {
        return JSON.parse(decodeURIComponent(header));
    } catch {
        return null;
    }
}

/**
 * Posts to an endpoint that reads the settings (the connection's, for a status check), carrying the settings changes
 * the server hasn't been sent, which it applies first.
 * @param {string} url
 * @param {object} [body]
 * @param {{ signal?: AbortSignal, cache?: RequestCache }} [init]
 * @returns {Promise<Response>}
 */
export async function postCarryingSettings(url, body = {}, init = {}) {
    const changes = carrier.take();
    /** @type {Response} */
    let response;
    try {
        response = await fetch(url, {
            ...init,
            method: 'POST',
            headers: getRequestHeaders(),
            body: JSON.stringify(changes ? { ...body, settings_changes: changes } : body),
        });
    } catch (error) {
        if (changes) carrier.returned(changes);
        throw error;
    }
    if (changes) {
        const saved = settingsSavedOf(response);
        if (saved) {
            await carrier.saved(saved, changes.keys);
        } else {
            const answer = await response.clone().json().catch(() => null);
            if (answer?.settings_not_saved) await carrier.conflicted(answer.conflictingKeys ?? undefined);
            else carrier.returned(changes);
        }
    }
    return response;
}
