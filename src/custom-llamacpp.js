import { TEXTGEN_TYPES } from './constants.js';
import { mergeObjectWithYaml, trimV1 } from './util.js';
import { connectionFor } from './connection.js';
import { read } from '../packages/areas/settings/setting.js';
import { CONNECTION_OPENAI_COMPATIBLE_INCLUDE_HEADERS } from '../public/scripts/settings.js';
import { connectionSecret } from './endpoints/secrets.js';
import { fetchTextgenStatus, knownModelName } from './backend-status.js';
import { logBackendFailure } from './backend-unreachable.js';
import { fetchOutgoing } from './outgoing-fetch.js';

export const MAX_REMEMBERED_LLAMACPP_URLS = 100;

/** @type {Map<string, boolean>} */
const detected = new Map();

/**
 * @param {unknown} data
 * @returns {boolean}
 */
export function isLlamaCppProps(data) {
    if (!data || typeof data !== 'object' || Array.isArray(data)) {
        return false;
    }
    const props = /** @type {Record<string, unknown>} */ (data);
    const settings = props.default_generation_settings;
    return !!settings && typeof settings === 'object' && !Array.isArray(settings)
        && typeof props.total_slots === 'number'
        && typeof props.build_info === 'string';
}

/**
 * @param {string} url
 * @param {Record<string, string>} headers
 * @returns {Promise<boolean|undefined>} undefined when the server gave no answer about itself: unreachable, or a 5xx
 *   (llama.cpp answers 503 while it loads a model)
 */
export async function probeLlamaCpp(url, headers) {
    let reply;
    try {
        reply = await fetchOutgoing(`${trimV1(url)}/props`, { method: 'GET', headers });
    } catch (error) {
        console.debug(`llama.cpp detection at ${url} failed: ${error}`);
        return undefined;
    }
    if (reply.status >= 500) {
        return undefined;
    }
    if (!reply.ok) {
        return false;
    }
    return isLlamaCppProps(await reply.json().catch(() => null));
}

/**
 * @param {string} url
 * @param {boolean} isLlamaCpp
 */
export function rememberLlamaCppDetection(url, isLlamaCpp) {
    const key = trimV1(url);
    detected.delete(key);
    detected.set(key, isLlamaCpp);
    while (detected.size > MAX_REMEMBERED_LLAMACPP_URLS) {
        detected.delete(detected.keys().next().value);
    }
}

/**
 * @param {string} url
 * @returns {boolean|undefined}
 */
export function recallLlamaCppDetection(url) {
    return detected.get(trimV1(url));
}

export function clearLlamaCppDetectionMemory() {
    detected.clear();
}

/**
 * Only the server's own answer is remembered, so a URL probed while its server was down is probed again next time.
 * @param {string} url
 * @param {Record<string, string>} headers
 * @returns {Promise<boolean>}
 */
export async function refreshLlamaCppDetection(url, headers) {
    const isLlamaCpp = await probeLlamaCpp(url, headers);
    if (isLlamaCpp === undefined) {
        detected.delete(trimV1(url));
        return false;
    }
    rememberLlamaCppDetection(url, isLlamaCpp);
    return isLlamaCpp;
}

/**
 * @param {import('./users.js').UserDirectoryList|undefined} directories
 * @param {string} includeHeaders
 * @param {string} [secretId] the setting `connection/secret`: the custom URL is the user's, so only the key it names is sent
 * @returns {Record<string, string>}
 */
export function customEndpointHeaders(directories, includeHeaders, secretId = '') {
    const apiKey = directories ? connectionSecret(directories, secretId) : '';
    const headers = {};
    mergeObjectWithYaml(headers, includeHeaders);
    return { 'Authorization': 'Bearer ' + apiKey, ...headers };
}

/**
 * @typedef {object} CustomLlamaCppEndpoint
 * @property {string} url
 * @property {Record<string, string>} headers
 */

/**
 * @param {string|undefined} url
 * @param {import('./users.js').UserDirectoryList|undefined} directories
 * @param {string} [includeHeaders] read from the settings, as they resolve in `settingsContext`, when not given
 * @param {import('./settings-reads.js').SettingsContext} [settingsContext]
 * @returns {Promise<CustomLlamaCppEndpoint|null>}
 */
export async function resolveCustomLlamaCppEndpoint(url, directories, includeHeaders = undefined, settingsContext = {}) {
    if (typeof url !== 'string' || !url) {
        return null;
    }
    let headerText = includeHeaders;
    const connection = directories ? connectionFor(directories, settingsContext) : null;
    if (headerText === undefined) {
        const saved = connection ? read(CONNECTION_OPENAI_COMPATIBLE_INCLUDE_HEADERS, connection.values) : undefined;
        headerText = typeof saved === 'string' ? saved : '';
        if (headerText.includes('{{')) {
            return null;
        }
    }
    const headers = customEndpointHeaders(directories, headerText, connection?.secret ?? '');
    const remembered = recallLlamaCppDetection(url);
    const isLlamaCpp = remembered ?? await refreshLlamaCppDetection(url, headers);
    return isLlamaCpp ? { url, headers } : null;
}

/**
 * @param {CustomLlamaCppEndpoint} endpoint
 * @returns {Promise<string|null>}
 */
export async function lookupCustomLlamaCppModel(endpoint) {
    try {
        const status = await fetchTextgenStatus(trimV1(endpoint.url), TEXTGEN_TYPES.LLAMACPP, { headers: { 'Content-Type': 'application/json', ...endpoint.headers } });
        return status.ok ? knownModelName(status.result) : null;
    } catch (error) {
        logBackendFailure(endpoint.url, error, () => console.warn(`Model lookup failed for the custom llama.cpp URL: ${error}`));
        return null;
    }
}
