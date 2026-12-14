import { default_settings as ccDefaults } from '../../public/scripts/chat-completion-defaults.js';
import { textgen_connection_defaults as tcDefaults } from '../../public/scripts/textgen-connection-defaults.js';

// The settings of a connection: which API and source or backend, each one's model, server and options, each a setting
// of its own under `connection/`. The tables are the page's keys, upstream's, and `[source, field]` each one's source.

export const CC_FIELDS = Object.freeze({
    openai_model: ['openai', 'model'],
    claude_model: ['claude', 'model'],
    openrouter_model: ['openrouter', 'model'],
    openrouter_use_fallback: ['openrouter', 'openrouter_use_fallback'],
    openrouter_providers: ['openrouter', 'openrouter_providers'],
    openrouter_quantizations: ['openrouter', 'openrouter_quantizations'],
    openrouter_allow_fallbacks: ['openrouter', 'openrouter_allow_fallbacks'],
    openrouter_middleout: ['openrouter', 'openrouter_middleout'],
    ai21_model: ['ai21', 'model'],
    mistralai_model: ['mistralai', 'model'],
    cohere_model: ['cohere', 'model'],
    perplexity_model: ['perplexity', 'model'],
    groq_model: ['groq', 'model'],
    chutes_model: ['chutes', 'model'],
    siliconflow_model: ['siliconflow', 'model'],
    siliconflow_endpoint: ['siliconflow', 'siliconflow_endpoint'],
    minimax_model: ['minimax', 'model'],
    minimax_endpoint: ['minimax', 'minimax_endpoint'],
    electronhub_model: ['electronhub', 'model'],
    nanogpt_model: ['nanogpt', 'model'],
    nanogpt_provider: ['nanogpt', 'nanogpt_provider'],
    nanogpt_payg_override: ['nanogpt', 'nanogpt_payg_override'],
    deepseek_model: ['deepseek', 'model'],
    aimlapi_model: ['aimlapi', 'model'],
    xai_model: ['xai', 'model'],
    pollinations_model: ['pollinations', 'model'],
    pollinations_endpoint: ['pollinations', 'pollinations_endpoint'],
    moonshot_model: ['moonshot', 'model'],
    fireworks_model: ['fireworks', 'model'],
    cometapi_model: ['cometapi', 'model'],
    custom_model: ['custom', 'model'],
    custom_url: ['custom', 'url'],
    custom_include_body: ['custom', 'custom_include_body'],
    custom_exclude_body: ['custom', 'custom_exclude_body'],
    custom_include_headers: ['custom', 'custom_include_headers'],
    google_model: ['makersuite', 'model'],
    vertexai_model: ['vertexai', 'model'],
    vertexai_auth_mode: ['vertexai', 'vertexai_auth_mode'],
    vertexai_region: ['vertexai', 'vertexai_region'],
    vertexai_express_project_id: ['vertexai', 'vertexai_express_project_id'],
    zai_model: ['zai', 'model'],
    zai_endpoint: ['zai', 'zai_endpoint'],
    workers_ai_model: ['workers_ai', 'model'],
    workers_ai_account_id: ['workers_ai', 'workers_ai_account_id'],
    azure_base_url: ['azure_openai', 'azure_base_url'],
    azure_deployment_name: ['azure_openai', 'azure_deployment_name'],
    azure_api_version: ['azure_openai', 'azure_api_version'],
    azure_openai_model: ['azure_openai', 'model'],
    reverse_proxy: ['*', 'reverse_proxy'],
    proxy_password: ['*', 'proxy_password'],
    bypass_status_check: ['*', 'bypass_status_check'],
    custom_prompt_post_processing: ['*', 'custom_prompt_post_processing'],
});

export const CC_PREFERENCE_KEYS = Object.freeze(['group_models', 'sort_models', 'show_external_models']);

export const TC_FIELDS = Object.freeze({
    mancer_model: ['mancer', 'model'],
    togetherai_model: ['togetherai', 'model'],
    infermaticai_model: ['infermaticai', 'model'],
    ollama_model: ['ollama', 'model'],
    openrouter_model: ['openrouter', 'model'],
    openrouter_providers: ['openrouter', 'openrouter_providers'],
    openrouter_quantizations: ['openrouter', 'openrouter_quantizations'],
    openrouter_allow_fallbacks: ['openrouter', 'openrouter_allow_fallbacks'],
    vllm_model: ['vllm', 'model'],
    aphrodite_model: ['aphrodite', 'model'],
    dreamgen_model: ['dreamgen', 'model'],
    tabby_model: ['tabby', 'model'],
    llamacpp_model: ['llamacpp', 'model'],
    custom_model: ['ooba', 'model'],
    featherless_model: ['featherless', 'model'],
    generic_model: ['generic', 'model'],
    bypass_status_check: ['*', 'bypass_status_check'],
});

/** The text completion backends' server addresses: `textgenerationwebui_settings.server_urls.<type>`, one each. */
export const SERVER_URLS = 'textgenerationwebui_settings.server_urls';

/** Our names of the connection settings that aren't one source's: the page's path of each. */
const SHARED = Object.freeze({
    'connection/api': ['main_api'],
    'connection/chat/source': ['oai_settings.chat_completion_source'],
    'connection/text/source': ['textgenerationwebui_settings.type'],
    'connection/proxy/url': ['oai_settings.reverse_proxy'],
    'connection/proxy/password': ['oai_settings.proxy_password'],
    'connection/chat/bypass_status_check': ['oai_settings.bypass_status_check'],
    'connection/chat/prompt_post_processing': ['oai_settings.custom_prompt_post_processing'],
    'connection/text/bypass_status_check': ['textgenerationwebui_settings.bypass_status_check'],
    'connection/kobold/url': ['kai_settings.api_server'],
    'connection/novel/model': ['nai_settings.model_novel'],
    'connection/extras/url': ['extension_settings.apiUrl'],
    'connection/extras/auto_connect': ['extension_settings.autoConnect'],
    // The stored secret a request uses, by its id; both families' requests read it.
    'connection/secret': ['oai_settings.secret_id', 'textgenerationwebui_settings.secret_id'],
});

/**
 * A source's own setting: `connection/<chat|text>/<source>/<field>`, the field without the source's name before it.
 * @param {'chat' | 'text'} family
 * @param {string} source
 * @param {string} field
 */
function sourceSetting(family, source, field) {
    const prefix = [`${source}_`, `${source.split('_')[0]}_`].find(p => field.startsWith(p));
    return `connection/${family}/${source}/${prefix ? field.slice(prefix.length) : field}`;
}

const BY_PATH = new Map([
    ...Object.entries(SHARED).flatMap(([id, paths]) => paths.map(path => /** @type {[string, string]} */ ([path, id]))),
    ...Object.entries(CC_FIELDS).filter(([, [source]]) => source !== '*').map(([key, [source, field]]) => /** @type {[string, string]} */ ([`oai_settings.${key}`, sourceSetting('chat', source, field)])),
    ...Object.entries(TC_FIELDS).filter(([, [source]]) => source !== '*').map(([key, [source, field]]) => /** @type {[string, string]} */ ([`textgenerationwebui_settings.${key}`, sourceSetting('text', source, field)])),
]);
const BY_ID = new Map();
for (const [path, id] of BY_PATH) BY_ID.set(id, [...BY_ID.get(id) ?? [], path]);

/**
 * Our name of the connection setting a page's path holds, if it holds one.
 * @param {string} path
 * @returns {string | undefined}
 */
export function connectionIdOf(path) {
    const found = BY_PATH.get(path);
    if (found) return found;
    const [object, second, type, ...rest] = path.split('.');
    if (object === 'textgenerationwebui_settings' && second === 'server_urls' && type && rest.length === 0) return `connection/text/${type}/url`;
    if (object === 'horde_settings' && second && type === undefined) return `connection/horde/${second}`;
    return undefined;
}

/**
 * The page's paths of a connection setting.
 * @param {string} id
 * @returns {string[]}
 */
export function connectionPathsOf(id) {
    const found = BY_ID.get(id);
    if (found) return found;
    const url = /^connection\/text\/([^/]+)\/url$/.exec(id);
    if (url) return [`${SERVER_URLS}.${url[1]}`];
    const horde = /^connection\/horde\/([^/]+)$/.exec(id);
    if (horde) return [`horde_settings.${horde[1]}`];
    return [];
}

export const COVERED = Object.freeze({
    chat: Object.freeze([...Object.keys(CC_FIELDS), ...CC_PREFERENCE_KEYS, 'chat_completion_source']),
    text: Object.freeze([...Object.keys(TC_FIELDS), 'server_urls']),
});

/**
 * The settings of a connection a page's settings leave out, as upstream's defaults give them.
 * @returns {[string, unknown][]}
 */
export function connectionDefaults() {
    return [
        ...Object.keys(CC_FIELDS).filter(key => Object.hasOwn(ccDefaults, key)).map(key => /** @type {[string, unknown]} */ ([`oai_settings.${key}`, ccDefaults[key]])),
        ...Object.keys(TC_FIELDS).filter(key => Object.hasOwn(tcDefaults, key)).map(key => /** @type {[string, unknown]} */ ([`textgenerationwebui_settings.${key}`, tcDefaults[key]])),
    ];
}

/**
 * The page's path of a source's model: a chat completion source's, or a text completion backend's.
 * @param {'openai' | 'textgenerationwebui'} family
 * @param {string} source
 * @returns {string | undefined}
 */
export function modelPathOf(family, source) {
    const [object, fields] = family === 'openai' ? ['oai_settings', CC_FIELDS] : ['textgenerationwebui_settings', TC_FIELDS];
    const key = Object.entries(fields).find(([, [s, field]]) => s === source && field === 'model')?.[0];
    return key === undefined ? undefined : `${object}.${key}`;
}
