import { pageDefaultAt, pagePathsOf, schemaOf, settingAtPage, settingNames } from './setting-schemas.js';
import { CONNECTION_MODE, CONNECTION_MODEL, CONNECTION_TYPE, CONNECTION_URL } from './settings-model/settings.js';

// Maps connection settings (`connection/type`, `connection/mode`, `connection/url`, `connection/model`, options) to
// and from upstream's page paths, which are keyed by `main_api`, `chat_completion_source` and text completion `type`.
// Also imported by the server.

/**
 * Per connection type: `chat` = chat completion source, `text` = text completion type, `api` = `main_api` for types
 * that are neither, `kobold` = KoboldAI API (shown as text completion type `text` when the server is KoboldCpp).
 * `unchecked`: the service has no status check; a chosen key (or reverse proxy) counts as connected.
 * `optionalCheck`: in that mode a failed status check still connects, with the failure as a note. `proxy`:
 * `connection/url` is a reverse proxy for the service, which `connection/proxy_password` signs in to.
 * @type {Readonly<Record<import('../packages/features/settings/settings-index.js').ConnectionType, Readonly<{ chat?: string, text?: string, api?: string, kobold?: true, unchecked?: true, optionalCheck?: 'chat' | 'text', proxy?: true }>>>}
 */
export const CONNECTION_TYPES = Object.freeze({
    openai: { chat: 'openai', proxy: true },
    claude: { chat: 'claude', unchecked: true, proxy: true },
    openrouter: { chat: 'openrouter', text: 'openrouter' },
    ai21: { chat: 'ai21', unchecked: true },
    mistralai: { chat: 'mistralai', proxy: true },
    cohere: { chat: 'cohere' },
    perplexity: { chat: 'perplexity', unchecked: true },
    groq: { chat: 'groq' },
    chutes: { chat: 'chutes' },
    siliconflow: { chat: 'siliconflow' },
    minimax: { chat: 'minimax', unchecked: true },
    electronhub: { chat: 'electronhub' },
    nanogpt: { chat: 'nanogpt' },
    deepseek: { chat: 'deepseek', proxy: true },
    aimlapi: { chat: 'aimlapi' },
    xai: { chat: 'xai', proxy: true },
    pollinations: { chat: 'pollinations' },
    moonshot: { chat: 'moonshot', proxy: true },
    fireworks: { chat: 'fireworks' },
    cometapi: { chat: 'cometapi' },
    google_ai_studio: { chat: 'makersuite', proxy: true },
    vertexai: { chat: 'vertexai', unchecked: true, proxy: true },
    zai: { chat: 'zai', unchecked: true, proxy: true },
    workers_ai: { chat: 'workers_ai' },
    azure_openai: { chat: 'azure_openai' },
    mancer: { text: 'mancer' },
    togetherai: { text: 'togetherai' },
    infermaticai: { text: 'infermaticai' },
    ollama: { text: 'ollama' },
    vllm: { text: 'vllm' },
    aphrodite: { text: 'aphrodite' },
    dreamgen: { text: 'dreamgen' },
    tabby: { text: 'tabby' },
    llamacpp: { text: 'llamacpp' },
    text_generation_webui: { text: 'ooba' },
    featherless: { text: 'featherless' },
    huggingface: { text: 'huggingface' },
    openai_compatible: { chat: 'custom', text: 'generic', optionalCheck: 'chat' },
    kobold: { kobold: true, text: 'koboldcpp' },
    novel: { api: 'novel' },
    horde: { api: 'koboldhorde' },
});

/**
 * `SECRET_KEYS` entry (public/scripts/secrets.js) holding a connection type's keys, for types whose entry isn't
 * `api_key_<type>`: the entry, or the setting that decides it and the entry per value of that setting.
 * @type {Readonly<Record<string, string | Readonly<{ by: string, keys: Readonly<Record<string, string>> }>>>}
 */
const SECRET_KEYS_OF_TYPE = Object.freeze({
    openai_compatible: { by: 'connection/mode', keys: { chat: 'api_key_custom', text: 'api_key_generic' } },
    vertexai: { by: 'connection/vertexai/auth_mode', keys: { express: 'api_key_vertexai', full: 'vertexai_service_account_json' } },
    kobold: 'api_key_koboldcpp',
    google_ai_studio: 'api_key_makersuite',
    text_generation_webui: 'api_key_ooba',
});

/**
 * `SECRET_KEYS` entry holding connection type `type`'s keys.
 * @param {string} type
 * @param {Record<string, unknown>} values by setting name; a missing setting reads as its default
 * @returns {string}
 */
export function secretKeyOfType(type, values) {
    const stated = SECRET_KEYS_OF_TYPE[type];
    if (stated === undefined) return `api_key_${type}`;
    if (typeof stated === 'string') return stated;
    const decider = Object.hasOwn(values, stated.by) ? values[stated.by] : schemaOf(stated.by)?.default;
    return stated.keys[String(decider)] ?? Object.values(stated.keys)[0];
}

/**
 * Where a connection type's model records (its status check's list) hold what `chat/sort_models` sorts by and
 * `chat/group_models` groups by, as dotted paths. `vendor`: the group is the text of `path` before the first of
 * `splits` it holds, lowercased if `lower`. `only`: records whose `path` is or lists `is` are listed; `skip`: records whose
 * `path` contains `contains`, case ignored, aren't.
 * @type {Readonly<Record<string, Readonly<{ name: string, context: string, prompt?: string, reply?: string, vendor: Readonly<{ path: string, splits: readonly string[], lower?: true }>, only?: Readonly<{ path: string, is: string }>, skip?: Readonly<{ path: string, contains: string }> }>>>}
 */
export const MODEL_LIST_FIELDS = Object.freeze({
    openrouter: { name: 'name', context: 'context_length', prompt: 'pricing.prompt', reply: 'pricing.completion', vendor: { path: 'id', splits: ['/'] } },
    chutes: { name: 'id', context: 'context_length', prompt: 'pricing.input', reply: 'pricing.output', vendor: { path: 'id', splits: ['/'] }, skip: { path: 'id', contains: 'affine' } },
    electronhub: { name: 'name', context: 'tokens', prompt: 'pricing.input', reply: 'pricing.output', vendor: { path: 'name', splits: [':'] }, only: { path: 'endpoints', is: '/v1/chat/completions' } },
    nanogpt: { name: 'name', context: 'context_length', prompt: 'pricing.prompt', reply: 'pricing.completion', vendor: { path: 'id', splits: ['/', '-'], lower: true } },
    aimlapi: { name: 'info.name', context: 'info.contextLength', vendor: { path: 'info.developer', splits: [] }, only: { path: 'type', is: 'chat-completion' } },
});

/** Model key under `oai_settings`, by chat completion source. */
const CHAT_MODEL_KEYS = Object.freeze({
    openai: 'openai_model', claude: 'claude_model', openrouter: 'openrouter_model', ai21: 'ai21_model',
    mistralai: 'mistralai_model', cohere: 'cohere_model', perplexity: 'perplexity_model', groq: 'groq_model',
    chutes: 'chutes_model', siliconflow: 'siliconflow_model', minimax: 'minimax_model', electronhub: 'electronhub_model',
    nanogpt: 'nanogpt_model', deepseek: 'deepseek_model', aimlapi: 'aimlapi_model', xai: 'xai_model',
    pollinations: 'pollinations_model', moonshot: 'moonshot_model', fireworks: 'fireworks_model',
    cometapi: 'cometapi_model', custom: 'custom_model', makersuite: 'google_model', vertexai: 'vertexai_model',
    zai: 'zai_model', workers_ai: 'workers_ai_model', azure_openai: 'azure_openai_model',
});

/** Model key under `textgenerationwebui_settings`, by text completion type. KoboldCpp and Hugging Face have none. */
const TEXT_MODEL_KEYS = Object.freeze({
    mancer: 'mancer_model', togetherai: 'togetherai_model', infermaticai: 'infermaticai_model', ollama: 'ollama_model',
    openrouter: 'openrouter_model', vllm: 'vllm_model', aphrodite: 'aphrodite_model', dreamgen: 'dreamgen_model',
    tabby: 'tabby_model', llamacpp: 'llamacpp_model', ooba: 'custom_model', featherless: 'featherless_model',
    generic: 'generic_model',
});

/** Text completion types with a user-set URL in `server_urls`; other types use the provider's fixed endpoint. */
const TEXT_SERVER_TYPES = Object.freeze(['ooba', 'vllm', 'aphrodite', 'tabby', 'koboldcpp', 'llamacpp', 'ollama', 'huggingface', 'generic']);

/** Upstream's URL map by text completion type; `connection/url` maps to the entry of the current type. */
export const SERVER_URLS = 'textgenerationwebui_settings.server_urls';

const KOBOLD_URL = 'kai_settings.api_server';
const CHAT = 'oai_settings';
const TEXT = 'textgenerationwebui_settings';

/**
 * Name of the connection setting stored at page path `path`, or undefined.
 * @param {string} path
 * @returns {string | undefined}
 */
export function connectionIdOf(path) {
    const name = settingAtPage(path);
    return name !== undefined && schemaOf(name)?.connection !== undefined ? name : undefined;
}

/**
 * True if `type` supports both chat and text completion, so `connection/mode` applies.
 * @param {string | undefined} type
 */
export function hasModes(type) {
    const known = type === undefined ? undefined : CONNECTION_TYPES[type];
    return Boolean(known?.chat && known.text && !known.kobold);
}

/**
 * Effective mode: `mode` for dual-mode types (default 'chat'), otherwise the type's only mode.
 * @param {string | undefined} type
 * @param {unknown} mode `connection/mode`
 * @returns {'chat' | 'text' | undefined}
 */
export function modeOf(type, mode) {
    const known = type === undefined ? undefined : CONNECTION_TYPES[type];
    if (!known) return undefined;
    if (hasModes(type)) return mode === 'text' ? 'text' : 'chat';
    return known.chat ? 'chat' : 'text';
}

/**
 * Connection type and mode from upstream's picker values.
 * @param {unknown} mainApi `main_api`
 * @param {unknown} source chat completion source; nullish means the default
 * @param {unknown} textType text completion type; nullish means the default
 * @returns {{ type: string, mode: 'chat' | 'text' } | undefined}
 */
export function typeOfPickers(mainApi, source, textType) {
    const find = (/** @type {'chat' | 'text'} */ mode, /** @type {unknown} */ name) => Object.keys(CONNECTION_TYPES).find(type => CONNECTION_TYPES[type][mode] === name);
    source ??= pageDefaultOf(`${CHAT}.chat_completion_source`);
    textType ??= pageDefaultOf(`${TEXT}.type`);
    let type;
    let mode = /** @type {'chat' | 'text'} */ ('text');
    if (mainApi === 'kobold') type = 'kobold';
    else if (mainApi === 'openai') {
        type = find('chat', source);
        mode = 'chat';
    } else if (mainApi === 'textgenerationwebui') type = find('text', textType);
    else type = Object.keys(CONNECTION_TYPES).find(name => CONNECTION_TYPES[name].api === mainApi);
    return type === undefined ? undefined : { type, mode };
}

/**
 * Upstream picker values for `type`. `source` and `textType` fall back to their defaults when not set by the type.
 * @param {string | undefined} type
 * @param {'chat' | 'text' | undefined} mode result of `modeOf`
 * @param {boolean} koboldCpp true if the KoboldAI server is KoboldCpp
 * @returns {{ main_api?: string, source: string, textType: string }}
 */
export function pickersOf(type, mode, koboldCpp) {
    const pickers = { source: String(pageDefaultOf(`${CHAT}.chat_completion_source`)), textType: String(pageDefaultOf(`${TEXT}.type`)) };
    const known = type === undefined ? undefined : CONNECTION_TYPES[type];
    if (!known) return pickers;
    if (known.api) return { ...pickers, main_api: known.api };
    if (known.kobold) return koboldCpp ? { ...pickers, main_api: 'textgenerationwebui', textType: /** @type {string} */ (known.text) } : { ...pickers, main_api: 'kobold' };
    if (mode === 'chat') return { ...pickers, main_api: 'openai', source: /** @type {string} */ (known.chat) };
    return { ...pickers, main_api: 'textgenerationwebui', textType: /** @type {string} */ (known.text) };
}

/**
 * Page path of the model setting for `type` in `mode`, or undefined.
 * @param {string | undefined} type
 * @param {'chat' | 'text' | undefined} mode
 * @returns {string | undefined}
 */
export function modelPathOf(type, mode) {
    const known = type === undefined ? undefined : CONNECTION_TYPES[type];
    if (!known) return undefined;
    if (type === 'novel') return 'nai_settings.model_novel';
    if (mode === 'chat' && known.chat) return `${CHAT}.${CHAT_MODEL_KEYS[known.chat]}`;
    if (mode === 'text' && known.text && Object.hasOwn(TEXT_MODEL_KEYS, known.text)) return `${TEXT}.${TEXT_MODEL_KEYS[known.text]}`;
    return undefined;
}

/**
 * Page path of the URL setting for `type` in `mode`, or undefined. Not used for KoboldAI, which stores the URL at two
 * paths (see KOBOLD_URL).
 * @param {string | undefined} type
 * @param {'chat' | 'text' | undefined} mode
 * @returns {string | undefined}
 */
function urlPathOf(type, mode) {
    const known = type === undefined ? undefined : CONNECTION_TYPES[type];
    if (!known || known.kobold) return undefined;
    if (mode === 'chat' && known.chat) return known.chat === 'custom' ? `${CHAT}.custom_url` : known.chat === 'azure_openai' ? `${CHAT}.azure_base_url` : `${CHAT}.reverse_proxy`;
    if (mode === 'text' && known.text && TEXT_SERVER_TYPES.includes(known.text)) return `${SERVER_URLS}.${known.text}`;
    return undefined;
}

/**
 * Server URL to KoboldAI API URL (appends `/api`).
 * @param {string} url
 */
const koboldApiOf = url => (url ? `${url.replace(/\/+$/, '')}/api` : '');

/**
 * KoboldAI API URL to server URL (strips `/api`).
 * @param {string} api
 */
const koboldServerOf = api => api.replace(/\/+$/, '').replace(/\/api$/, '');

/**
 * @param {string} path
 * @returns {unknown}
 */
function pageDefaultOf(path) {
    const name = settingAtPage(path);
    return name === undefined ? undefined : pageDefaultAt(name, path);
}

/**
 * @param {Record<string, any>} object
 * @param {string} path
 */
function at(object, path) {
    return path.split('.').reduce((value, key) => (value && typeof value === 'object' ? value[key] : undefined), object);
}

/** Connection option settings, i.e. all except type, mode, model and URL. */
const optionNames = () => settingNames().filter(name => schemaOf(name)?.connection !== undefined && !['type', 'mode', 'model', 'url'].includes(/** @type {string} */ (schemaOf(name)?.connection)));

/**
 * Reads connection settings, by name, from page (or upstream) settings. An option stored at both chat and text paths
 * is read from the current mode's path. A model equal to the type's default becomes `''`. Types without a URL path
 * produce no `connection/url`, so the stored URL is left unchanged.
 * @param {Record<string, any>} page page or upstream settings
 * @returns {Record<string, unknown>}
 */
export function connectionOfPage(page) {
    /** @type {Record<string, unknown>} */
    const out = {};
    const mainApi = at(page, 'main_api');
    const picked = typeOfPickers(mainApi, at(page, `${CHAT}.chat_completion_source`), at(page, `${TEXT}.type`));
    const type = picked?.type;
    const mode = picked?.mode;
    if (picked) {
        out[CONNECTION_TYPE.name] = type;
        if (hasModes(type)) out[CONNECTION_MODE.name] = mode;
        const modelPath = modelPathOf(type, mode);
        const model = modelPath === undefined ? undefined : at(page, modelPath);
        if (model !== undefined) out[CONNECTION_MODEL.name] = model === pageDefaultOf(/** @type {string} */ (modelPath)) ? '' : model;
        if (type === 'kobold') {
            const url = mainApi === 'kobold' ? at(page, KOBOLD_URL) : at(page, `${SERVER_URLS}.koboldcpp`);
            if (typeof url === 'string') out[CONNECTION_URL.name] = mainApi === 'kobold' ? koboldServerOf(url) : url;
        } else {
            const urlPath = urlPathOf(type, mode);
            if (urlPath !== undefined) out[CONNECTION_URL.name] = at(page, urlPath) ?? '';
        }
    }
    const preferred = mode === 'text' ? TEXT : CHAT;
    for (const name of optionNames()) {
        const paths = pagePathsOf(name).filter(path => at(page, path) !== undefined);
        if (paths.length === 0) continue;
        out[name] = at(page, paths.find(path => path.startsWith(`${preferred}.`)) ?? paths[0]);
    }
    return out;
}

/**
 * Inverse of `connectionOfPage`: page values by path from resolved connection settings. Model paths of other types
 * are reset to their defaults and their URL paths to ''; an empty model leaves the default in place. Options are
 * written to every page path they have.
 * @param {(name: string) => unknown} resolved returns a connection setting's value
 * @param {(url: string) => boolean} koboldCpp true if the KoboldAI server at `url` was last detected as KoboldCpp
 * @returns {Record<string, unknown>} values by path
 */
export function connectionPage(resolved, koboldCpp) {
    /** @type {Record<string, unknown>} */
    const out = {};
    const type = /** @type {string | undefined} */ (resolved(CONNECTION_TYPE.name));
    const mode = modeOf(type, resolved(CONNECTION_MODE.name));
    const url = String(resolved(CONNECTION_URL.name) ?? '');
    const pickers = pickersOf(type, mode, type === 'kobold' && koboldCpp(url));
    if (pickers.main_api !== undefined) out.main_api = pickers.main_api;
    out[`${CHAT}.chat_completion_source`] = pickers.source;
    out[`${TEXT}.type`] = pickers.textType;

    const modelPath = modelPathOf(type, mode);
    const model = resolved(CONNECTION_MODEL.name);
    for (const path of pagePathsOf(CONNECTION_MODEL.name)) out[path] = pageDefaultOf(path);
    if (modelPath !== undefined && model !== undefined && model !== '') out[modelPath] = model;

    for (const path of pagePathsOf(CONNECTION_URL.name)) if (!path.startsWith(`${SERVER_URLS}.`)) out[path] = '';
    if (type === 'kobold') {
        out[KOBOLD_URL] = koboldApiOf(url);
        out[`${SERVER_URLS}.koboldcpp`] = url;
    } else {
        const urlPath = urlPathOf(type, mode);
        if (urlPath !== undefined) out[urlPath] = url;
    }

    for (const name of optionNames()) {
        const value = resolved(name);
        if (value === undefined) continue;
        for (const path of pagePathsOf(name)) out[path] = value;
    }
    return out;
}
