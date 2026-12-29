import { setAdditionalHeadersByType } from './additional-headers.js';
import { cleanStatusUrl } from './backend-status.js';
import { ServerNotReady, askServer } from './backend-asks.js';
import { chatSourceOf, connectionFor } from './connection.js';
import { CHAT_COMPLETION_SOURCES, TEXTGEN_TYPES } from './constants.js';
import { connectionSecret } from './endpoints/secrets.js';
import { fetchOutgoing } from './outgoing-fetch.js';

const MISTRAL_API_URL = 'https://api.mistral.ai/v1';

const MISTRAL_MODELS_MAX_AGE_MS = 60 * 60 * 1000;
/** Short, since `ollama pull` or `ollama cp` can put another model behind a tag at any time. */
const OLLAMA_MODEL_MAX_AGE_MS = 60 * 1000;
const RETRY_MS = 60 * 1000;
const TIMEOUT_MS = 5000;
const MAX_REMEMBERED_REPLIES = 100;

/** @type {Map<string, { reply: Promise<any|null>, expires: number }>} */
const replies = new Map();

export function clearModelAliases() {
    replies.clear();
}

/**
 * @param {string} key
 * @param {number} maxAge ms
 * @param {string} url
 * @param {() => { method: string, headers: Record<string, string>, body?: string }} requestOf
 * @param {(url: string, init: RequestInit) => Promise<Response>} [ask]
 * @returns {Promise<any|null>} the parsed reply, null if there is none
 */
function rememberedReply(key, maxAge, url, requestOf, ask = fetchOutgoing) {
    const known = replies.get(key);
    if (known && performance.now() < known.expires) {
        return known.reply;
    }
    const entry = { reply: Promise.resolve(null), expires: performance.now() + maxAge };
    entry.reply = (async () => {
        try {
            const response = await ask(url, { ...requestOf(), signal: AbortSignal.timeout(TIMEOUT_MS) });
            if (response.ok) return await response.json();
            console.warn(`Model names from ${url} failed: ${response.status} ${response.statusText}`);
        } catch (error) {
            // `askServer` remembers it, and for how long.
            if (error instanceof ServerNotReady) {
                entry.expires = 0;
                return null;
            }
            console.warn(`Model names from ${url} failed:`, error.message);
        }
        entry.expires = performance.now() + RETRY_MS;
        return null;
    })();
    replies.delete(key);
    replies.set(key, entry);
    if (replies.size > MAX_REMEMBERED_REPLIES) {
        replies.delete(/** @type {string} */ (replies.keys().next().value));
    }
    return entry.reply;
}

/**
 * Other names of a Mistral API model, from the connection's own model list (`id`, `name` and `aliases` of
 * https://docs.mistral.ai/openapi.yaml ModelCard).
 * @param {string} model
 * @param {import('./users.js').UserDirectoryList|undefined} directories
 * @param {import('./settings-reads.js').SettingsContext|undefined} settingsContext
 * @returns {Promise<string[]>}
 */
async function mistralNames(model, directories, settingsContext) {
    if (!directories || !settingsContext) return [];
    const connection = connectionFor(directories, settingsContext);
    if (chatSourceOf(connection) !== CHAT_COMPLETION_SOURCES.MISTRALAI) return [];
    const url = `${(connection.url || MISTRAL_API_URL).replace(/\/+$/, '')}/models`;
    const secret = connectionSecret(directories, connection.secret);
    if (!secret && !connection.url) return [];
    const list = await rememberedReply(
        JSON.stringify(['mistralai', url, directories.root, connection.secret]), MISTRAL_MODELS_MAX_AGE_MS, url,
        () => ({ method: 'GET', headers: { 'Accept': 'application/json', 'Authorization': `Bearer ${secret}` } }),
    );
    const cards = Array.isArray(list?.data) ? list.data : [];
    return cards
        .map(card => [card?.id, card?.name, ...(Array.isArray(card?.aliases) ? card.aliases : [])].filter(name => typeof name === 'string'))
        .filter(names => names.includes(model))
        .flat();
}

/**
 * Names for the model behind an Ollama tag, made from what its GGUF file says of itself.
 * @param {string} model
 * @param {string|undefined} url
 * @param {import('./users.js').UserDirectoryList|undefined} directories
 * @param {string|undefined} secretId
 * @returns {Promise<string[]>}
 */
async function ollamaNames(model, url, directories, secretId) {
    if (!url) return [];
    const baseUrl = cleanStatusUrl('textgenerationwebui', url).replace(/\/+$/, '');
    const shown = await rememberedReply(
        JSON.stringify(['ollama', baseUrl, model]), OLLAMA_MODEL_MAX_AGE_MS, `${baseUrl}/api/show`,
        () => {
            const headers = { 'Content-Type': 'application/json' };
            if (directories) setAdditionalHeadersByType(headers, TEXTGEN_TYPES.OLLAMA, baseUrl, directories, secretId ?? null);
            return { method: 'POST', headers, body: JSON.stringify({ model }) };
        },
        (address, init) => askServer(address, init, { server: baseUrl }),
    );
    const info = shown?.model_info ?? {};
    /** @param {string} key */
    const field = key => typeof info[`general.${key}`] === 'string' ? info[`general.${key}`].trim() : '';
    const size = field('size_label');
    const names = [field('name')];
    if (field('basename') && size) names.push([field('basename'), size, field('finetune')].filter(Boolean).join('-'));
    if (size) names.push(`${model.replace(/:[^:/]*$/, '')}:${size}`);
    return names.filter(Boolean);
}

/**
 * Other names the service gives the model it now serves as `model`, e.g. the dated id behind `mistral-large-latest`.
 * Asked for when needed, since a service can move an alias to another model. Empty if it gives none.
 * @param {string} model
 * @param {{ api: string, type?: string, source?: string, url?: string, secretId?: string }} state
 * @param {{ directories?: import('./users.js').UserDirectoryList, settingsContext?: import('./settings-reads.js').SettingsContext }} [options]
 * @returns {Promise<string[]>}
 */
export async function lookupModelAliases(model, state, { directories, settingsContext } = {}) {
    if (state.api === 'openai' && state.source === CHAT_COMPLETION_SOURCES.MISTRALAI) {
        return mistralNames(model, directories, settingsContext);
    }
    if (state.api === 'textgenerationwebui' && state.type === TEXTGEN_TYPES.OLLAMA) {
        return ollamaNames(model, state.url, directories, state.secretId);
    }
    return [];
}
