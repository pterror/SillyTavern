import { default_settings as ccDefaults } from '../../public/scripts/chat-completion-defaults.js';
import { textgen_connection_defaults as tcDefaults } from '../../public/scripts/textgen-connection-defaults.js';

// The settings of a connection: which API and source or backend, each one's model, server and options. Each is a
// setting of its own, named as upstream's path holds it; `[source, field]` says what each was to upstream's sources.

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
 * The setting holding a source's model: a chat completion source's, or a text completion backend's.
 * @param {'openai' | 'textgenerationwebui'} family
 * @param {string} source
 * @returns {string | undefined}
 */
export function modelSettingOf(family, source) {
    const [object, fields] = family === 'openai' ? ['oai_settings', CC_FIELDS] : ['textgenerationwebui_settings', TC_FIELDS];
    const key = Object.entries(fields).find(([, [s, field]]) => s === source && field === 'model')?.[0];
    return key === undefined ? undefined : `${object}.${key}`;
}
