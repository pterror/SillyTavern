import { TEXTGEN_TYPES } from './constants.js';
import { setAdditionalHeadersByType } from './additional-headers.js';
import { trimV1 } from './util.js';
import { askAfresh, askServer, logBackendFailure } from './backend-asks.js';

export const PROPS_REUSE_MS = 5000;

/**
 * @typedef {object} LlamaCppPropsBackend
 * @property {string} api
 * @property {string} type
 * @property {string} url
 * @property {string} model
 * @property {Record<string, string>} headers
 */

/** @type {Map<string, { props: object, at: number }>} */
const recent = new Map();

/**
 * @param {LlamaCppPropsBackend} backend
 * @returns {string}
 */
function backendKey({ api, type, url, model }) {
    return JSON.stringify([api, type, url, model]);
}

/**
 * @param {number} now
 */
function evictStaleResponses(now) {
    for (const [key, entry] of recent) {
        if (now - entry.at >= PROPS_REUSE_MS) {
            recent.delete(key);
        }
    }
}

export function clearLlamaCppPropsMemory() {
    recent.clear();
}

/**
 * @param {LlamaCppPropsBackend} backend
 * @returns {Promise<object|null>}
 */
export async function fetchLlamaCppProps(backend) {
    if (!backend.url) return null;
    let url = `${trimV1(backend.url)}/props`;
    if (backend.model) {
        url += `?model=${encodeURIComponent(backend.model)}`;
    }
    try {
        const reply = await askServer(url, { method: 'GET', headers: backend.headers }, { server: backend.url });
        if (!reply.ok) {
            console.warn(`llama.cpp /props at ${backend.url} answered ${reply.status}`);
            return null;
        }
        const props = await reply.json();
        return props && typeof props === 'object' && !Array.isArray(props) ? props : null;
    } catch (error) {
        logBackendFailure(backend.url, error, () => console.warn(`llama.cpp /props at ${backend.url} failed: ${error}`));
        return null;
    }
}

/**
 * @typedef {object} LlamaCppPropsCheck
 * @property {(backend: LlamaCppPropsBackend) => Promise<object|null>} ask
 * @property {object|null|undefined} props
 */

/**
 * @param {{ reuse: boolean }} options `reuse`: goes by a recent answer or failure
 * @returns {LlamaCppPropsCheck}
 */
export function createLlamaCppPropsCheck({ reuse }) {
    /** @type {Map<string, Promise<object|null>>} */
    const propsRequests = new Map();
    /** @type {LlamaCppPropsCheck} */
    const check = {
        props: undefined,
        ask(backend) {
            const key = backendKey(backend);
            if (!propsRequests.has(key)) {
                if (!reuse) askAfresh(backend.url);
                propsRequests.set(key, askProps(backend, key, reuse));
            }
            return propsRequests.get(key).then(props => {
                check.props = props;
                return props;
            });
        },
    };
    return check;
}

/**
 * @param {LlamaCppPropsBackend} backend
 * @param {string} key
 * @param {boolean} reuse
 * @returns {Promise<object|null>}
 */
async function askProps(backend, key, reuse) {
    evictStaleResponses(Date.now());
    const lastFetch = recent.get(key);
    if (reuse && lastFetch) {
        return lastFetch.props;
    }
    const props = await fetchLlamaCppProps(backend);
    if (props) {
        recent.delete(key);
        recent.set(key, { props, at: Date.now() });
    }
    return props;
}

/**
 * @param {string} url
 * @param {string} model
 * @param {import('./users.js').UserDirectoryList|undefined} directories
 * @param {string} [secretId] `connection/secret` id
 * @returns {LlamaCppPropsBackend}
 */
export function textgenLlamaCppBackend(url, model, directories, secretId = undefined) {
    const headers = {};
    if (directories) {
        setAdditionalHeadersByType(headers, TEXTGEN_TYPES.LLAMACPP, trimV1(url), directories, secretId ?? null);
    }
    return { api: 'textgenerationwebui', type: TEXTGEN_TYPES.LLAMACPP, url, model, headers };
}

/**
 * @param {any} props
 * @returns {string|null|undefined}
 */
export function llamaCppPropsModelName(props) {
    if (!props || typeof props !== 'object' || !('model_alias' in props)) {
        return undefined;
    }
    const alias = props.model_alias;
    const modelPath = typeof props.model_path === 'string' ? props.model_path : '';
    if (typeof alias === 'string' && alias !== '' && alias !== modelPath) {
        return alias;
    }
    const fileName = modelPath.slice(modelPath.lastIndexOf('/') + 1);
    return fileName || null;
}
