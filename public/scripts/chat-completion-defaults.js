import { pageDefaults, pageKeyOf } from './setting-schemas.js';
import {
    CHAT_ASSISTANT_IMPERSONATION,
    CHAT_CONTINUE_NUDGE_PROMPT,
    CHAT_CONTINUE_POSTFIX,
    CHAT_CONTINUE_PREFILL,
    CHAT_ENABLE_WEB_SEARCH,
    CHAT_FREQUENCY_PENALTY,
    CHAT_FUNCTION_CALLING,
    CHAT_GROUP_MODELS,
    CHAT_GROUP_NUDGE_PROMPT,
    CHAT_IMPERSONATION_PROMPT,
    CHAT_INLINE_IMAGE_QUALITY,
    CHAT_MAX_CONTEXT_UNLOCKED,
    CHAT_MEDIA_INLINING,
    CHAT_MIN_P,
    CHAT_N,
    CHAT_NAMES_BEHAVIOR,
    CHAT_NEW_GROUP_CHAT_PROMPT,
    CHAT_OPENAI_MAX_CONTEXT,
    CHAT_OPENAI_MAX_TOKENS,
    CHAT_PRESENCE_PENALTY,
    CHAT_PROMPTS,
    CHAT_PROMPT_ORDER,
    CHAT_REASONING_EFFORT,
    CHAT_REPETITION_PENALTY,
    CHAT_REQUEST_IMAGES,
    CHAT_REQUEST_IMAGE_ASPECT_RATIO,
    CHAT_REQUEST_IMAGE_RESOLUTION,
    CHAT_SEED,
    CHAT_SEND_IF_EMPTY,
    CHAT_SHOW_EXTERNAL_MODELS,
    CHAT_SHOW_THOUGHTS,
    CHAT_SORT_MODELS,
    CHAT_SQUASH_SYSTEM_MESSAGES,
    CHAT_STREAM_OPENAI,
    CHAT_TEMPERATURE,
    CHAT_TOOL_CALL_RECURSE_LIMIT,
    CHAT_TOOL_REASONING_MODE,
    CHAT_TOP_A,
    CHAT_TOP_K,
    CHAT_TOP_P,
    CHAT_USE_SYSPROMPT,
    CHAT_VERBOSITY,
    CHAT_WI_FORMAT,
    CONNECTION_AZURE_OPENAI_API_VERSION,
    CONNECTION_AZURE_OPENAI_DEPLOYMENT_NAME,
    CONNECTION_BYPASS_STATUS_CHECK,
    CONNECTION_MINIMAX_ENDPOINT,
    CONNECTION_MODEL,
    CONNECTION_NANOGPT_PAYG_OVERRIDE,
    CONNECTION_NANOGPT_PROVIDER,
    CONNECTION_OPENAI_COMPATIBLE_EXCLUDE_BODY,
    CONNECTION_OPENAI_COMPATIBLE_INCLUDE_BODY,
    CONNECTION_OPENAI_COMPATIBLE_INCLUDE_HEADERS,
    CONNECTION_OPENROUTER_ALLOW_FALLBACKS,
    CONNECTION_OPENROUTER_MIDDLEOUT,
    CONNECTION_OPENROUTER_PROVIDERS,
    CONNECTION_OPENROUTER_QUANTIZATIONS,
    CONNECTION_OPENROUTER_USE_FALLBACK,
    CONNECTION_POLLINATIONS_ENDPOINT,
    CONNECTION_PROMPT_POST_PROCESSING,
    CONNECTION_SILICONFLOW_ENDPOINT,
    CONNECTION_TYPE,
    CONNECTION_URL,
    CONNECTION_VERTEXAI_AUTH_MODE,
    CONNECTION_VERTEXAI_EXPRESS_PROJECT_ID,
    CONNECTION_VERTEXAI_REGION,
    CONNECTION_WORKERS_AI_ACCOUNT_ID,
    CONNECTION_ZAI_ENDPOINT,
} from './settings.js';

export const default_main_prompt = 'Write {{char}}\'s next reply in a fictional chat between {{group}} and {{user}}.';
export const default_nsfw_prompt = '';
export const default_jailbreak_prompt = '';
export const default_enhance_definitions_prompt = 'If you have more knowledge of {{char}}, add to the character\'s lore and personality to enhance them but keep the Character Sheet\'s definitions absolute.';
export const openrouter_website_model = 'OR_Website';
export const chat_completion_sources = {
    OPENAI: 'openai',
    CLAUDE: 'claude',
    OPENROUTER: 'openrouter',
    AI21: 'ai21',
    MAKERSUITE: 'makersuite',
    VERTEXAI: 'vertexai',
    MISTRALAI: 'mistralai',
    CUSTOM: 'custom',
    COHERE: 'cohere',
    PERPLEXITY: 'perplexity',
    GROQ: 'groq',
    ELECTRONHUB: 'electronhub',
    CHUTES: 'chutes',
    NANOGPT: 'nanogpt',
    DEEPSEEK: 'deepseek',
    AIMLAPI: 'aimlapi',
    XAI: 'xai',
    POLLINATIONS: 'pollinations',
    MOONSHOT: 'moonshot',
    FIREWORKS: 'fireworks',
    COMETAPI: 'cometapi',
    AZURE_OPENAI: 'azure_openai',
    ZAI: 'zai',
    SILICONFLOW: 'siliconflow',
    WORKERS_AI: 'workers_ai',
    MINIMAX: 'minimax',
};
const character_names_behavior = {
    NONE: 'none',
    DEFAULT: 'default',
    COMPLETION: 'completion',
    CONTENT: 'content',
};
export const custom_prompt_post_processing_types = {
    NONE: '',
    /** @deprecated */
    CLAUDE: 'claude',
    MERGE: 'merge',
    MERGE_TOOLS: 'merge_tools',
    SEMI: 'semi',
    SEMI_TOOLS: 'semi_tools',
    STRICT: 'strict',
    STRICT_TOOLS: 'strict_tools',
    SINGLE: 'single',
};
export const POLLINATIONS_ENDPOINT = {
    AUTHENTICATED: 'authenticated',
    ANONYMOUS: 'anonymous',
};
// The settings' defaults are their schema entries'; the bias presets are given here.
export const default_settings = pageDefaults('oai_settings');
/**
 * @param {ChatCompletionSettings} settings
 */
export function migrateChatCompletionSettings(settings) {
    const migrateMap = [
        { oldKey: 'names_in_completion', oldValue: true, newKey: 'names_behavior', newValue: character_names_behavior.COMPLETION },
        { oldKey: 'chat_completion_source', oldValue: 'palm', newKey: 'chat_completion_source', newValue: chat_completion_sources.MAKERSUITE },
        { oldKey: 'custom_prompt_post_processing', oldValue: custom_prompt_post_processing_types.CLAUDE, newKey: 'custom_prompt_post_processing', newValue: custom_prompt_post_processing_types.MERGE },
        { oldKey: 'ai21_model', oldValue: /^j2-/, newKey: 'ai21_model', newValue: 'jamba-large' },
        { oldKey: 'google_model', oldValue: 'gemini-3.1-flash-lite-preview', newKey: 'google_model', newValue: 'gemini-3.1-flash-lite' },
        { oldKey: 'vertexai_model', oldValue: 'gemini-3.1-flash-lite-preview', newKey: 'vertexai_model', newValue: 'gemini-3.1-flash-lite' },
        { oldKey: 'google_model', oldValue: 'gemini-3.1-flash-image-preview', newKey: 'google_model', newValue: 'gemini-3.1-flash-image' },
        { oldKey: 'vertexai_model', oldValue: 'gemini-3.1-flash-image-preview', newKey: 'vertexai_model', newValue: 'gemini-3.1-flash-image' },
        { oldKey: 'google_model', oldValue: 'gemini-3-pro-image-preview', newKey: 'google_model', newValue: 'gemini-3-pro-image' },
        { oldKey: 'vertexai_model', oldValue: 'gemini-3-pro-image-preview', newKey: 'vertexai_model', newValue: 'gemini-3-pro-image' },
        { oldKey: 'image_inlining', oldValue: false, newKey: 'media_inlining', newValue: false },
        { oldKey: 'image_inlining', oldValue: true, newKey: 'media_inlining', newValue: true },
        { oldKey: 'video_inlining', oldValue: true, newKey: 'media_inlining', newValue: true },
        { oldKey: 'audio_inlining', oldValue: true, newKey: 'media_inlining', newValue: true },
        { oldKey: 'claude_use_sysprompt', oldValue: true, newKey: 'use_sysprompt', newValue: true },
        { oldKey: 'use_makersuite_sysprompt', oldValue: true, newKey: 'use_sysprompt', newValue: true },
        { oldKey: 'mistralai_model', oldValue: /^(mistral-medium|mistral-small)$/, newKey: 'mistralai_model', newValue: (settings.mistralai_model + '-latest') },
        { oldKey: 'deepseek_model', oldValue: /^deepseek-(chat|reasoner|coder|v4-flash)$/, newKey: 'deepseek_model', newValue: 'deepseek-flash' },
        { oldKey: 'openrouter_sort_models', oldValue: 'alphabetically', newKey: 'sort_models', newValue: 'alphabetically' },
        { oldKey: 'openrouter_sort_models', oldValue: 'pricing.prompt', newKey: 'sort_models', newValue: 'pricing.prompt' },
        { oldKey: 'openrouter_sort_models', oldValue: 'context_length', newKey: 'sort_models', newValue: 'context_length' },
        { oldKey: 'openrouter_group_models', oldValue: true, newKey: 'group_models', newValue: true },
    ];

    for (const migration of migrateMap) {
        if (Object.hasOwn(settings, migration.oldKey)) {
            const shouldMigrate = migration.oldValue instanceof RegExp
                ? migration.oldValue.test(settings[migration.oldKey])
                : settings[migration.oldKey] === migration.oldValue;
            if (shouldMigrate) {
                settings[migration.newKey] = migration.newValue;
            }
            if (migration.oldKey !== migration.newKey) {
                delete settings[migration.oldKey];
            }
        }
    }
}

const keyOf = (/** @type {import('../../packages/areas/settings/setting.js').SettingDeclaration} */ declaration, /** @type {string | undefined} */ key = undefined) =>
    pageKeyOf(declaration, 'oai_settings', key);

/**
 * Each chat completion preset file's key: the page's control, the setting's key in `oai_settings`, whether the control
 * is a checkbox, and whether the setting is the connection's.
 * @type {Record<string, [string, string, boolean, boolean]>}
 */
export const settingsToUpdate = {
    chat_completion_source: ['#chat_completion_source', keyOf(CONNECTION_TYPE), false, true],
    temperature: ['#temp_openai', keyOf(CHAT_TEMPERATURE), false, false],
    frequency_penalty: ['#freq_pen_openai', keyOf(CHAT_FREQUENCY_PENALTY), false, false],
    presence_penalty: ['#pres_pen_openai', keyOf(CHAT_PRESENCE_PENALTY), false, false],
    top_p: ['#top_p_openai', keyOf(CHAT_TOP_P), false, false],
    top_k: ['#top_k_openai', keyOf(CHAT_TOP_K), false, false],
    top_a: ['#top_a_openai', keyOf(CHAT_TOP_A), false, false],
    min_p: ['#min_p_openai', keyOf(CHAT_MIN_P), false, false],
    repetition_penalty: ['#repetition_penalty_openai', keyOf(CHAT_REPETITION_PENALTY), false, false],
    max_context_unlocked: ['#oai_max_context_unlocked', keyOf(CHAT_MAX_CONTEXT_UNLOCKED), true, false],
    group_models: ['#cc_group_models', keyOf(CHAT_GROUP_MODELS), true, true],
    sort_models: ['#cc_sort_models', keyOf(CHAT_SORT_MODELS), false, true],
    openai_model: ['#model_openai_select', keyOf(CONNECTION_MODEL, 'openai_model'), false, true],
    claude_model: ['#model_claude_select', keyOf(CONNECTION_MODEL, 'claude_model'), false, true],
    openrouter_model: ['#model_openrouter_select', keyOf(CONNECTION_MODEL, 'openrouter_model'), false, true],
    openrouter_use_fallback: ['#openrouter_use_fallback', keyOf(CONNECTION_OPENROUTER_USE_FALLBACK), true, true],
    openrouter_providers: ['#openrouter_providers_chat', keyOf(CONNECTION_OPENROUTER_PROVIDERS), false, true],
    openrouter_quantizations: ['#openrouter_quantizations_chat', keyOf(CONNECTION_OPENROUTER_QUANTIZATIONS), false, true],
    openrouter_allow_fallbacks: ['#openrouter_allow_fallbacks', keyOf(CONNECTION_OPENROUTER_ALLOW_FALLBACKS), true, true],
    openrouter_middleout: ['#openrouter_middleout', keyOf(CONNECTION_OPENROUTER_MIDDLEOUT), false, true],
    tool_reasoning_mode: ['#tool_reasoning_mode', keyOf(CHAT_TOOL_REASONING_MODE), false, false],
    ai21_model: ['#model_ai21_select', keyOf(CONNECTION_MODEL, 'ai21_model'), false, true],
    mistralai_model: ['#model_mistralai_select', keyOf(CONNECTION_MODEL, 'mistralai_model'), false, true],
    cohere_model: ['#model_cohere_select', keyOf(CONNECTION_MODEL, 'cohere_model'), false, true],
    perplexity_model: ['#model_perplexity_select', keyOf(CONNECTION_MODEL, 'perplexity_model'), false, true],
    groq_model: ['#model_groq_select', keyOf(CONNECTION_MODEL, 'groq_model'), false, true],
    chutes_model: ['#model_chutes_select', keyOf(CONNECTION_MODEL, 'chutes_model'), false, true],
    siliconflow_model: ['#model_siliconflow_select', keyOf(CONNECTION_MODEL, 'siliconflow_model'), false, true],
    siliconflow_endpoint: ['#siliconflow_endpoint', keyOf(CONNECTION_SILICONFLOW_ENDPOINT), false, true],
    minimax_model: ['#model_minimax_select', keyOf(CONNECTION_MODEL, 'minimax_model'), false, true],
    minimax_endpoint: ['#minimax_endpoint', keyOf(CONNECTION_MINIMAX_ENDPOINT), false, true],
    electronhub_model: ['#model_electronhub_select', keyOf(CONNECTION_MODEL, 'electronhub_model'), false, true],
    nanogpt_model: ['#model_nanogpt_select', keyOf(CONNECTION_MODEL, 'nanogpt_model'), false, true],
    nanogpt_provider: ['#nanogpt_provider', keyOf(CONNECTION_NANOGPT_PROVIDER), false, true],
    nanogpt_payg_override: ['#nanogpt_payg_override', keyOf(CONNECTION_NANOGPT_PAYG_OVERRIDE), true, true],
    deepseek_model: ['#model_deepseek_select', keyOf(CONNECTION_MODEL, 'deepseek_model'), false, true],
    aimlapi_model: ['#model_aimlapi_select', keyOf(CONNECTION_MODEL, 'aimlapi_model'), false, true],
    xai_model: ['#model_xai_select', keyOf(CONNECTION_MODEL, 'xai_model'), false, true],
    pollinations_model: ['#model_pollinations_select', keyOf(CONNECTION_MODEL, 'pollinations_model'), false, true],
    pollinations_endpoint: ['#pollinations_endpoint', keyOf(CONNECTION_POLLINATIONS_ENDPOINT), false, true],
    moonshot_model: ['#model_moonshot_select', keyOf(CONNECTION_MODEL, 'moonshot_model'), false, true],
    fireworks_model: ['#model_fireworks_select', keyOf(CONNECTION_MODEL, 'fireworks_model'), false, true],
    cometapi_model: ['#model_cometapi_select', keyOf(CONNECTION_MODEL, 'cometapi_model'), false, true],
    custom_model: ['#custom_model_id', keyOf(CONNECTION_MODEL, 'custom_model'), false, true],
    custom_url: ['#custom_api_url_text', keyOf(CONNECTION_URL, 'custom_url'), false, true],
    custom_include_body: ['#custom_include_body', keyOf(CONNECTION_OPENAI_COMPATIBLE_INCLUDE_BODY), false, true],
    custom_exclude_body: ['#custom_exclude_body', keyOf(CONNECTION_OPENAI_COMPATIBLE_EXCLUDE_BODY), false, true],
    custom_include_headers: ['#custom_include_headers', keyOf(CONNECTION_OPENAI_COMPATIBLE_INCLUDE_HEADERS), false, true],
    custom_prompt_post_processing: ['#custom_prompt_post_processing', keyOf(CONNECTION_PROMPT_POST_PROCESSING), false, true],
    google_model: ['#model_google_select', keyOf(CONNECTION_MODEL, 'google_model'), false, true],
    vertexai_model: ['#model_vertexai_select', keyOf(CONNECTION_MODEL, 'vertexai_model'), false, true],
    zai_model: ['#model_zai_select', keyOf(CONNECTION_MODEL, 'zai_model'), false, true],
    zai_endpoint: ['#zai_endpoint', keyOf(CONNECTION_ZAI_ENDPOINT), false, true],
    workers_ai_model: ['#model_workers_ai_select', keyOf(CONNECTION_MODEL, 'workers_ai_model'), false, true],
    workers_ai_account_id: ['#workers_ai_account_id', keyOf(CONNECTION_WORKERS_AI_ACCOUNT_ID), false, true],
    openai_max_context: ['#openai_max_context', keyOf(CHAT_OPENAI_MAX_CONTEXT), false, false],
    openai_max_tokens: ['#openai_max_tokens', keyOf(CHAT_OPENAI_MAX_TOKENS), false, false],
    names_behavior: ['#names_behavior', keyOf(CHAT_NAMES_BEHAVIOR), false, false],
    send_if_empty: ['#send_if_empty_textarea', keyOf(CHAT_SEND_IF_EMPTY), false, false],
    impersonation_prompt: ['#impersonation_prompt_textarea', keyOf(CHAT_IMPERSONATION_PROMPT), false, false],
    new_group_chat_prompt: ['#newgroupchat_prompt_textarea', keyOf(CHAT_NEW_GROUP_CHAT_PROMPT), false, false],
    continue_nudge_prompt: ['#continue_nudge_prompt_textarea', keyOf(CHAT_CONTINUE_NUDGE_PROMPT), false, false],
    reverse_proxy: ['#openai_reverse_proxy', keyOf(CONNECTION_URL, 'reverse_proxy'), false, true],
    wi_format: ['#wi_format_textarea', keyOf(CHAT_WI_FORMAT), false, false],
    group_nudge_prompt: ['#group_nudge_prompt_textarea', keyOf(CHAT_GROUP_NUDGE_PROMPT), false, false],
    stream_openai: ['#stream_toggle', keyOf(CHAT_STREAM_OPENAI), true, false],
    prompts: ['', keyOf(CHAT_PROMPTS), false, false],
    prompt_order: ['', keyOf(CHAT_PROMPT_ORDER), false, false],
    show_external_models: ['#openai_show_external_models', keyOf(CHAT_SHOW_EXTERNAL_MODELS), true, true],
    assistant_impersonation: ['#claude_assistant_impersonation', keyOf(CHAT_ASSISTANT_IMPERSONATION), false, false],
    use_sysprompt: ['#use_sysprompt', keyOf(CHAT_USE_SYSPROMPT), true, false],
    vertexai_auth_mode: ['#vertexai_auth_mode', keyOf(CONNECTION_VERTEXAI_AUTH_MODE), false, true],
    vertexai_region: ['#vertexai_region', keyOf(CONNECTION_VERTEXAI_REGION), false, true],
    vertexai_express_project_id: ['#vertexai_express_project_id', keyOf(CONNECTION_VERTEXAI_EXPRESS_PROJECT_ID), false, true],
    squash_system_messages: ['#squash_system_messages', keyOf(CHAT_SQUASH_SYSTEM_MESSAGES), true, false],
    media_inlining: ['#openai_media_inlining', keyOf(CHAT_MEDIA_INLINING), true, false],
    inline_image_quality: ['#openai_inline_image_quality', keyOf(CHAT_INLINE_IMAGE_QUALITY), false, false],
    continue_prefill: ['#continue_prefill', keyOf(CHAT_CONTINUE_PREFILL), true, false],
    continue_postfix: ['#continue_postfix', keyOf(CHAT_CONTINUE_POSTFIX), false, false],
    function_calling: ['#openai_function_calling', keyOf(CHAT_FUNCTION_CALLING), true, false],
    tool_call_recurse_limit: ['#tool_call_recurse_limit', keyOf(CHAT_TOOL_CALL_RECURSE_LIMIT), false, false],
    show_thoughts: ['#openai_show_thoughts', keyOf(CHAT_SHOW_THOUGHTS), true, false],
    reasoning_effort: ['#openai_reasoning_effort', keyOf(CHAT_REASONING_EFFORT), false, false],
    verbosity: ['#openai_verbosity', keyOf(CHAT_VERBOSITY), false, false],
    enable_web_search: ['#openai_enable_web_search', keyOf(CHAT_ENABLE_WEB_SEARCH), true, false],
    seed: ['#seed_openai', keyOf(CHAT_SEED), false, false],
    n: ['#n_openai', keyOf(CHAT_N), false, false],
    bypass_status_check: ['#openai_bypass_status_check', keyOf(CONNECTION_BYPASS_STATUS_CHECK), true, true],
    request_images: ['#openai_request_images', keyOf(CHAT_REQUEST_IMAGES), true, false],
    request_image_aspect_ratio: ['#request_image_aspect_ratio', keyOf(CHAT_REQUEST_IMAGE_ASPECT_RATIO), false, false],
    request_image_resolution: ['#request_image_resolution', keyOf(CHAT_REQUEST_IMAGE_RESOLUTION), false, false],
    azure_base_url: ['#azure_base_url', keyOf(CONNECTION_URL, 'azure_base_url'), false, true],
    azure_deployment_name: ['#azure_deployment_name', keyOf(CONNECTION_AZURE_OPENAI_DEPLOYMENT_NAME), false, true],
    azure_api_version: ['#azure_api_version', keyOf(CONNECTION_AZURE_OPENAI_API_VERSION), false, true],
    azure_openai_model: ['#azure_openai_model', keyOf(CONNECTION_MODEL, 'azure_openai_model'), false, true],
};

/**
 * @param {Record<string, any> | undefined} saved
 * @returns {Record<string, any>}
 */
export function chatCompletionSettingsWithDefaults(saved) {
    const settings = structuredClone(saved ?? {});
    migrateChatCompletionSettings(settings);
    for (const key of Object.keys(default_settings)) {
        settings[key] = settings[key] ?? structuredClone(default_settings[key]);
    }
    return settings;
}

export const CONNECTION_PRESET_KEYS = Object.freeze(Object.entries(settingsToUpdate).filter(([, [, , , isConnection]]) => isConnection).map(([key]) => key));
