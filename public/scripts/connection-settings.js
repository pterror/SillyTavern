import { pagePathsOf, schemaOf, settingAtPage, settingNames } from './setting-schemas.js';
import { CONNECTION_MODE, CONNECTION_MODEL, CONNECTION_TYPE, CONNECTION_URL } from './settings.js';

// The settings of a connection (docs/design/settings.md, Presets): its type, the protocol or service; its mode where the
// type has two; the URL, model and chosen secret; and each type's options. The page and upstream hold them at their own
// paths, under the pickers they have (main API, chat completion source, text completion type): this module maps the
// two ways, the page shown picking the paths of the type in use. Shared: the server maps the page's paths with it.

/**
 * Each type: `chat` the chat completion source and `text` the text completion type it is on the page; `api` the main
 * API of a type that is neither; `kobold` the KoboldAI API, whose server, when KoboldCpp, the page shows as the
 * text completion type `text`.
 * @type {Readonly<Record<string, Readonly<{ chat?: string, text?: string, api?: string, kobold?: true }>>>}
 */
export const CONNECTION_TYPES = Object.freeze({
    openai: { chat: 'openai' },
    claude: { chat: 'claude' },
    openrouter: { chat: 'openrouter', text: 'openrouter' },
    ai21: { chat: 'ai21' },
    mistralai: { chat: 'mistralai' },
    cohere: { chat: 'cohere' },
    perplexity: { chat: 'perplexity' },
    groq: { chat: 'groq' },
    chutes: { chat: 'chutes' },
    siliconflow: { chat: 'siliconflow' },
    minimax: { chat: 'minimax' },
    electronhub: { chat: 'electronhub' },
    nanogpt: { chat: 'nanogpt' },
    deepseek: { chat: 'deepseek' },
    aimlapi: { chat: 'aimlapi' },
    xai: { chat: 'xai' },
    pollinations: { chat: 'pollinations' },
    moonshot: { chat: 'moonshot' },
    fireworks: { chat: 'fireworks' },
    cometapi: { chat: 'cometapi' },
    google_ai_studio: { chat: 'makersuite' },
    vertexai: { chat: 'vertexai' },
    zai: { chat: 'zai' },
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
    openai_compatible: { chat: 'custom', text: 'generic' },
    kobold: { kobold: true, text: 'koboldcpp' },
    novel: { api: 'novel' },
    horde: { api: 'koboldhorde' },
});

/** The key of each chat completion source's model under `oai_settings`. */
const CHAT_MODEL_KEYS = Object.freeze({
    openai: 'openai_model', claude: 'claude_model', openrouter: 'openrouter_model', ai21: 'ai21_model',
    mistralai: 'mistralai_model', cohere: 'cohere_model', perplexity: 'perplexity_model', groq: 'groq_model',
    chutes: 'chutes_model', siliconflow: 'siliconflow_model', minimax: 'minimax_model', electronhub: 'electronhub_model',
    nanogpt: 'nanogpt_model', deepseek: 'deepseek_model', aimlapi: 'aimlapi_model', xai: 'xai_model',
    pollinations: 'pollinations_model', moonshot: 'moonshot_model', fireworks: 'fireworks_model',
    cometapi: 'cometapi_model', custom: 'custom_model', makersuite: 'google_model', vertexai: 'vertexai_model',
    zai: 'zai_model', workers_ai: 'workers_ai_model', azure_openai: 'azure_openai_model',
});

/** The key of each text completion type's model under `textgenerationwebui_settings`; KoboldCpp and Hugging Face have none. */
const TEXT_MODEL_KEYS = Object.freeze({
    mancer: 'mancer_model', togetherai: 'togetherai_model', infermaticai: 'infermaticai_model', ollama: 'ollama_model',
    openrouter: 'openrouter_model', vllm: 'vllm_model', aphrodite: 'aphrodite_model', dreamgen: 'dreamgen_model',
    tabby: 'tabby_model', llamacpp: 'llamacpp_model', ooba: 'custom_model', featherless: 'featherless_model',
    generic: 'generic_model',
});

/** The text completion types whose server the user gives, each under `server_urls`; the others' is the service's own. */
const TEXT_SERVER_TYPES = Object.freeze(['ooba', 'vllm', 'aphrodite', 'tabby', 'koboldcpp', 'llamacpp', 'ollama', 'huggingface', 'generic']);

/** The text completion servers' addresses, by type: upstream's map, of which `connection/url` is the type in use's. */
export const SERVER_URLS = 'textgenerationwebui_settings.server_urls';

const KOBOLD_URL = 'kai_settings.api_server';
const CHAT = 'oai_settings';
const TEXT = 'textgenerationwebui_settings';

/**
 * Our name of the connection setting a page's path holds, if it holds one.
 * @param {string} path
 * @returns {string | undefined}
 */
export function connectionIdOf(path) {
    const name = settingAtPage(path);
    return name !== undefined && schemaOf(name)?.connection !== undefined ? name : undefined;
}

/**
 * Whether a type is both chat and text completion, which `connection/mode` picks between.
 * @param {string | undefined} type
 */
export function hasModes(type) {
    const known = type === undefined ? undefined : CONNECTION_TYPES[type];
    return Boolean(known?.chat && known.text && !known.kobold);
}

/**
 * The mode a type is used in: the one stated where it has two, else the one it implies.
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
 * The type and mode the page's pickers show.
 * @param {unknown} mainApi `main_api`
 * @param {unknown} source the chat completion source; none: its default
 * @param {unknown} textType the text completion type; none: its default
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
 * The page's pickers for a type: the main API, and the chat completion source and text completion type shown under it,
 * each the default where it isn't the type's.
 * @param {string | undefined} type
 * @param {'chat' | 'text' | undefined} mode as `modeOf` gives it
 * @param {boolean} koboldCpp whether the KoboldAI server in use is KoboldCpp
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
 * The page's path of a type's model in a mode, if the page holds one.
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
 * The page's path of a type's URL in a mode, if the page holds one; KoboldAI's, which is two, isn't one of them.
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
 * KoboldAI's API address, the server's address under `/api`.
 * @param {string} url
 */
const koboldApiOf = url => (url ? `${url.replace(/\/+$/, '')}/api` : '');

/**
 * A server's address from its KoboldAI API address.
 * @param {string} api
 */
const koboldServerOf = api => api.replace(/\/+$/, '').replace(/\/api$/, '');

/**
 * The value a page's path shows when no setting states it: a type's own default, where a setting's paths have one each.
 * @param {string} path
 * @returns {unknown}
 */
function pageDefaultOf(path) {
    const name = settingAtPage(path);
    const meta = name === undefined ? undefined : schemaOf(name);
    return meta?.pageDefaults && Object.hasOwn(meta.pageDefaults, path) ? meta.pageDefaults[path] : meta?.default;
}

/**
 * @param {Record<string, any>} object
 * @param {string} path
 */
function at(object, path) {
    return path.split('.').reduce((value, key) => (value && typeof value === 'object' ? value[key] : undefined), object);
}

/** The connection settings but the type, mode, model and URL: each at its page paths, read at the mode's. */
const optionNames = () => settingNames().filter(name => schemaOf(name)?.connection !== undefined && !['type', 'mode', 'model', 'url'].includes(/** @type {string} */ (schemaOf(name)?.connection)));

/**
 * The connection settings the page's settings state, by name: the type and mode from the pickers, the model and URL at
 * the type's paths in its mode, an option held at two paths at the mode's. A model the type's own default is none
 * stated (`''`), as the page shows that for none. A type with no URL path states none: its URL is kept, for the type it was set for.
 * @param {Record<string, any>} page the page's (or upstream's) settings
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
 * The page's paths of the connection settings, as the settings resolve: the pickers of the type, the model and URL at
 * the type's paths in its mode (every other type's model its default, every other URL none), each option at each of
 * its paths. A model none states shows the type's default.
 * @param {(name: string) => unknown} resolved a connection setting's value
 * @param {(url: string) => boolean} koboldCpp whether the KoboldAI server at a URL is KoboldCpp, as last detected
 * @returns {Record<string, unknown>} values by path; none for a picker or URL path with nothing to show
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
