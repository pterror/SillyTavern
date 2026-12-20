import { CHAT_COMPLETION_SOURCES, OPENAI_REASONING_EFFORT_MODELS, ZAI_ENDPOINT, POLLINATIONS_ENDPOINT, SILICONFLOW_ENDPOINT, MINIMAX_ENDPOINT } from './constants.js';
import { substituteNames } from './name-substitution.js';
import { computeLogitBias } from './endpoints/tokenizers.js';
import { createStoredEncoder } from './token-count-store.js';
import { chatSourceOf } from './connection.js';
import { read } from '../packages/features/settings/setting.js';
import {
    CONNECTION_AZURE_OPENAI_API_VERSION, CONNECTION_AZURE_OPENAI_DEPLOYMENT_NAME, CONNECTION_MINIMAX_ENDPOINT, CONNECTION_NANOGPT_PAYG_OVERRIDE,
    CONNECTION_NANOGPT_PROVIDER, CONNECTION_OPENAI_COMPATIBLE_EXCLUDE_BODY, CONNECTION_OPENAI_COMPATIBLE_INCLUDE_BODY,
    CONNECTION_OPENAI_COMPATIBLE_INCLUDE_HEADERS, CONNECTION_OPENROUTER_ALLOW_FALLBACKS, CONNECTION_OPENROUTER_MIDDLEOUT,
    CONNECTION_OPENROUTER_PROVIDERS, CONNECTION_OPENROUTER_QUANTIZATIONS, CONNECTION_OPENROUTER_USE_FALLBACK, CONNECTION_POLLINATIONS_ENDPOINT,
    CONNECTION_PROMPT_POST_PROCESSING, CONNECTION_SILICONFLOW_ENDPOINT, CONNECTION_VERTEXAI_AUTH_MODE, CONNECTION_VERTEXAI_EXPRESS_PROJECT_ID,
    CONNECTION_VERTEXAI_REGION, CONNECTION_WORKERS_AI_ACCOUNT_ID, CONNECTION_ZAI_ENDPOINT,
} from '../public/scripts/settings.js';

const openaiMaxStopStrings = 4;

const gptSources = [CHAT_COMPLETION_SOURCES.OPENAI, CHAT_COMPLETION_SOURCES.AZURE_OPENAI, CHAT_COMPLETION_SOURCES.OPENROUTER];

const seedSupportedSources = [
    CHAT_COMPLETION_SOURCES.OPENAI, CHAT_COMPLETION_SOURCES.AZURE_OPENAI, CHAT_COMPLETION_SOURCES.OPENROUTER,
    CHAT_COMPLETION_SOURCES.MISTRALAI, CHAT_COMPLETION_SOURCES.CUSTOM, CHAT_COMPLETION_SOURCES.COHERE,
    CHAT_COMPLETION_SOURCES.GROQ, CHAT_COMPLETION_SOURCES.ELECTRONHUB, CHAT_COMPLETION_SOURCES.NANOGPT,
    CHAT_COMPLETION_SOURCES.XAI, CHAT_COMPLETION_SOURCES.POLLINATIONS, CHAT_COMPLETION_SOURCES.AIMLAPI,
    CHAT_COMPLETION_SOURCES.VERTEXAI, CHAT_COMPLETION_SOURCES.MAKERSUITE, CHAT_COMPLETION_SOURCES.CHUTES,
];

const proxySupportedSources = [
    CHAT_COMPLETION_SOURCES.CLAUDE, CHAT_COMPLETION_SOURCES.OPENAI, CHAT_COMPLETION_SOURCES.MISTRALAI,
    CHAT_COMPLETION_SOURCES.MAKERSUITE, CHAT_COMPLETION_SOURCES.VERTEXAI, CHAT_COMPLETION_SOURCES.DEEPSEEK,
    CHAT_COMPLETION_SOURCES.XAI, CHAT_COMPLETION_SOURCES.ZAI, CHAT_COMPLETION_SOURCES.MOONSHOT,
];

const logprobsSupportedSources = [
    CHAT_COMPLETION_SOURCES.OPENAI, CHAT_COMPLETION_SOURCES.AZURE_OPENAI, CHAT_COMPLETION_SOURCES.OPENROUTER,
    CHAT_COMPLETION_SOURCES.CUSTOM, CHAT_COMPLETION_SOURCES.DEEPSEEK, CHAT_COMPLETION_SOURCES.XAI,
    CHAT_COMPLETION_SOURCES.AIMLAPI, CHAT_COMPLETION_SOURCES.CHUTES,
];

export const logitBiasSources = [
    CHAT_COMPLETION_SOURCES.OPENAI, CHAT_COMPLETION_SOURCES.AZURE_OPENAI, CHAT_COMPLETION_SOURCES.OPENROUTER,
    CHAT_COMPLETION_SOURCES.ELECTRONHUB, CHAT_COMPLETION_SOURCES.CHUTES, CHAT_COMPLETION_SOURCES.CUSTOM,
];

const multiswipeSources = [
    CHAT_COMPLETION_SOURCES.OPENAI, CHAT_COMPLETION_SOURCES.AZURE_OPENAI, CHAT_COMPLETION_SOURCES.CUSTOM,
    CHAT_COMPLETION_SOURCES.XAI, CHAT_COMPLETION_SOURCES.AIMLAPI, CHAT_COMPLETION_SOURCES.MOONSHOT,
];

const reasoningEffortSources = [
    CHAT_COMPLETION_SOURCES.OPENAI, CHAT_COMPLETION_SOURCES.AZURE_OPENAI, CHAT_COMPLETION_SOURCES.CUSTOM,
    CHAT_COMPLETION_SOURCES.XAI, CHAT_COMPLETION_SOURCES.AIMLAPI, CHAT_COMPLETION_SOURCES.OPENROUTER,
    CHAT_COMPLETION_SOURCES.POLLINATIONS, CHAT_COMPLETION_SOURCES.PERPLEXITY, CHAT_COMPLETION_SOURCES.COMETAPI,
    CHAT_COMPLETION_SOURCES.ELECTRONHUB, CHAT_COMPLETION_SOURCES.CHUTES, CHAT_COMPLETION_SOURCES.DEEPSEEK,
    CHAT_COMPLETION_SOURCES.FIREWORKS,
];

const reasoning_effort_types = { auto: 'auto', off: 'off', low: 'low', medium: 'medium', high: 'high', min: 'min', max: 'max' };

// OpenAI models that take `reasoning_effort: 'none'`: GPT-5.1 introduced it; GPT-6 Astra and 6.1 Sol reject it
// (https://developers.openai.com/api/docs/guides/reasoning). The chat-latest models take only a fixed effort
// (constants.js `OPENAI_FIXED_REASONING_EFFORT`) or none at all.
const isOpenAiNoReasoningModel = (/** @type {string} */ model) =>
    /^(?:gpt-5\.[1-9]|gpt-6-(?:sol|luna)|gpt-6\.1-terra)/.test(model) && !/chat-latest/.test(model);

/**
 * The request value for `off`, or undefined where the source can't stop reasoning and gets `min` instead.
 * `off` itself is for a sender that turns it into the provider's own switch.
 * @param {string} model
 * @param {string | undefined} source
 */
function offReasoningEffort(model, source) {
    switch (source) {
        // https://openrouter.ai/docs/use-cases/reasoning-tokens: effort `none` disables reasoning.
        case CHAT_COMPLETION_SOURCES.OPENROUTER:
            return 'none';
        case CHAT_COMPLETION_SOURCES.OPENAI:
        case CHAT_COMPLETION_SOURCES.AZURE_OPENAI:
            return isOpenAiNoReasoningModel(model) ? 'none' : undefined;
        case CHAT_COMPLETION_SOURCES.CUSTOM:
            if (OPENAI_REASONING_EFFORT_MODELS.includes(model)) return isOpenAiNoReasoningModel(model) ? 'none' : undefined;
            return reasoning_effort_types.off;
        case CHAT_COMPLETION_SOURCES.DEEPSEEK:
            return reasoning_effort_types.off;
        default:
            return undefined;
    }
}

export const verbosity_levels = { auto: 'auto', low: 'low', medium: 'medium', high: 'high' };

const clamp = (value, min, max) => Math.min(Math.max(value, min), max);

/**
 * @param {Record<string, any>} settings
 * @param {string} model
 * @param {string | undefined} source chat completion source
 * @param {{ electronHubReasoningEfforts?: string[] | null }} [options]
 */
function getReasoningEffort(settings, model, source, { electronHubReasoningEfforts = null } = {}) {
    if (!reasoningEffortSources.includes(source)) {
        return settings.reasoning_effort;
    }

    let effort = settings.reasoning_effort;
    if (effort === reasoning_effort_types.off) {
        const off = offReasoningEffort(model, source);
        if (off !== undefined) return off;
        effort = reasoning_effort_types.min;
    }

    function resolveReasoningEffort() {
        if (source === CHAT_COMPLETION_SOURCES.DEEPSEEK) {
            switch (effort) {
                case reasoning_effort_types.auto: return undefined;
                case reasoning_effort_types.min:
                case reasoning_effort_types.low: return reasoning_effort_types.low;
                case reasoning_effort_types.max: return reasoning_effort_types.max;
                default: return reasoning_effort_types.high;
            }
        }

        if (source === CHAT_COMPLETION_SOURCES.FIREWORKS) {
            switch (effort) {
                case reasoning_effort_types.auto: return undefined;
                case reasoning_effort_types.min: return reasoning_effort_types.low;
                default: return effort;
            }
        }

        if (source === CHAT_COMPLETION_SOURCES.CUSTOM && /^koboldcpp\/(.+)$/.test(model)) {
            switch (effort) {
                case reasoning_effort_types.auto: return undefined;
                case reasoning_effort_types.min: return 'minimal';
                case reasoning_effort_types.low: return 'low';
                case reasoning_effort_types.medium: return 'medium';
                case reasoning_effort_types.high: return 'high';
                case reasoning_effort_types.max: return 'xhigh';
                default: return effort;
            }
        }

        switch (effort) {
            case reasoning_effort_types.auto:
                return undefined;
            case reasoning_effort_types.min:
                if (CHAT_COMPLETION_SOURCES.OPENROUTER === source && !settings.show_thoughts) {
                    return 'none';
                }
                if ([CHAT_COMPLETION_SOURCES.OPENAI, CHAT_COMPLETION_SOURCES.AZURE_OPENAI].includes(source)) {
                    if (/^(?:gpt-5\.(?:4|5|6)|gpt-6-(?:sol|luna)|gpt-6\.1-terra)/.test(model)) return 'none';
                    if (/^gpt-5/.test(model)) return reasoning_effort_types.min;
                }
                return reasoning_effort_types.low;
            case reasoning_effort_types.max:
                if ([CHAT_COMPLETION_SOURCES.OPENAI, CHAT_COMPLETION_SOURCES.AZURE_OPENAI].includes(source)
                    && /^gpt-6(?:\.\d+)?-/.test(model)) {
                    return reasoning_effort_types.max;
                }
                if ([CHAT_COMPLETION_SOURCES.OPENAI, CHAT_COMPLETION_SOURCES.AZURE_OPENAI].includes(source)
                    && /^gpt-5\.6/.test(model)) {
                    return 'xhigh';
                }
                return reasoning_effort_types.high;
            default:
                return effort;
        }
    }

    const reasoningEffort = resolveReasoningEffort();

    if (source === CHAT_COMPLETION_SOURCES.ELECTRONHUB) {
        if (Array.isArray(electronHubReasoningEfforts) && reasoningEffort) {
            return electronHubReasoningEfforts.includes(reasoningEffort) ? reasoningEffort : undefined;
        }
    }

    return reasoningEffort;
}

function getVerbosity(settings) {
    if (settings.verbosity === verbosity_levels.auto) return undefined;
    return settings.verbosity;
}

/**
 * @typedef {object} ChatCompletionGenerationContext
 * @property {object} [jsonSchema]
 * @property {object} [logitBias]
 * @property {{text?: string, value?: number}[]} [biasPresetEntries]
 * @property {string[]} [droppedBiasEntries]
 * @property {(limit?: number) => string[]} [getStoppingStrings]
 * @property {string[]} [groupNames]
 * @property {boolean} [useLogprobs]
 * @property {string[]} [electronHubReasoningEfforts]
 * @property {object} [toolsPayload]
 * @property {{name1?: string, name2?: string}} [macroContext]
 * @property {string} [chatId]
 * @property {import('./users.js').UserDirectoryList} [directories]
 * @property {import('./llamacpp-props.js').LlamaCppPropsCheck} [llamaCppProps]
 * @property {import('./token-count-store.js').PendingTokenRows} [tokenCountRows]
 * @property {import('./connection.js').Connection} connection
 */

/**
 * @param {object} settings
 * @param {string} model
 * @param {string} type
 * @param {{role: string, content: any}[]} messages
 * @param {ChatCompletionGenerationContext} context
 * @returns {Promise<{generate_data: object, stream: boolean, canMultiSwipe: boolean}>}
 */
export async function createGenerationParameters(settings, model, type, messages, context) {
    const {
        jsonSchema = null,
        logitBias: logitBiasOverride = undefined,
        biasPresetEntries = undefined,
        droppedBiasEntries = undefined,
        getStoppingStrings = () => [],
        groupNames = [],
        useLogprobs = false,
        electronHubReasoningEfforts = null,
        toolsPayload = undefined,
        macroContext = {},
        chatId = undefined,
        directories = undefined,
        llamaCppProps = undefined,
        tokenCountRows = undefined,
        connection,
    } = context;
    const source = chatSourceOf(connection);
    /** @type {(declaration: import('../packages/features/settings/setting.js').SettingDeclaration) => any} */
    const option = declaration => read(declaration, connection.values);

    if (!Array.isArray(messages)) {
        throw new Error('messages must be an array');
    }
    messages = messages.filter(msg => msg && typeof msg === 'object');

    const isDeepSeekVisionModel = typeof model === 'string' && /deepseek-(?:flash|v4-flash)/i.test(model);
    if (isDeepSeekVisionModel) {
        messages = messages.flatMap((message) => {
            if (!['system', 'assistant'].includes(message.role) || !Array.isArray(message.content)) {
                return [message];
            }
            const content = message.content.filter(block => block?.type !== 'image_url');
            return content.length > 0 ? [{ ...message, content }] : [];
        });
    }

    const isO1 = gptSources.includes(source) && ['o1-2024-12-17', 'o1'].includes(model);
    const isWorkersAIJsonMode = source === CHAT_COMPLETION_SOURCES.WORKERS_AI && jsonSchema;
    const stream = settings.stream_openai && type !== 'quiet' && !isO1 && !isWorkersAIJsonMode;

    const noMultiSwipeTypes = ['quiet', 'impersonate', 'continue'];
    const canMultiSwipe = settings.n > 1 && !noMultiSwipeTypes.includes(type) && multiswipeSources.includes(source);

    let logit_bias = {};
    if (logitBiasOverride !== undefined) {
        logit_bias = logitBiasOverride;
    } else if (Array.isArray(biasPresetEntries) && biasPresetEntries.length && logitBiasSources.includes(source)) {
        const storedEncoder = tokenCountRows && directories
            ? createStoredEncoder({ directories, pending: tokenCountRows, llamaCppProps })
            : undefined;
        const tokenizing = source === CHAT_COMPLETION_SOURCES.CUSTOM
            ? { url: connection.url, directories, customIncludeHeaders: substituteNames(option(CONNECTION_OPENAI_COMPATIBLE_INCLUDE_HEADERS), macroContext), llamaCppProps, storedEncoder }
            : { directories, storedEncoder };
        logit_bias = await computeLogitBias(biasPresetEntries, model, droppedBiasEntries, source, tokenizing);
    }
    if (Object.keys(logit_bias).length === 0) {
        logit_bias = undefined;
    }

    const generate_data = {
        'type': type,
        'messages': messages,
        'model': model,
        'temperature': Number(settings.temp_openai),
        'frequency_penalty': Number(settings.freq_pen_openai),
        'presence_penalty': Number(settings.pres_pen_openai),
        'top_p': Number(settings.top_p_openai),
        'max_tokens': settings.openai_max_tokens,
        'stream': stream,
        'logit_bias': logit_bias,
        'stop': getStoppingStrings(openaiMaxStopStrings),
        'chat_completion_source': source,
        'n': canMultiSwipe ? settings.n : undefined,
        'user_name': macroContext.name1,
        'char_name': macroContext.name2,
        'group_names': groupNames,
        'include_reasoning': Boolean(settings.show_thoughts),
        'reasoning_effort': getReasoningEffort(settings, model, source, { electronHubReasoningEfforts }),
        'enable_web_search': Boolean(settings.enable_web_search),
        'request_images': Boolean(settings.request_images),
        'request_image_resolution': String(settings.request_image_resolution),
        'request_image_aspect_ratio': String(settings.request_image_aspect_ratio),
        'custom_prompt_post_processing': option(CONNECTION_PROMPT_POST_PROCESSING),
        'verbosity': getVerbosity(settings),
    };

    if (source === CHAT_COMPLETION_SOURCES.AZURE_OPENAI) {
        generate_data.azure_base_url = connection.url;
        generate_data.azure_deployment_name = option(CONNECTION_AZURE_OPENAI_DEPLOYMENT_NAME);
        generate_data.azure_api_version = option(CONNECTION_AZURE_OPENAI_API_VERSION);
        if (/^gpt-[34]/.test(model)) {
            delete generate_data.reasoning_effort;
        }
    }

    if (!canMultiSwipe && toolsPayload) {
        Object.assign(generate_data, toolsPayload);
    }

    if (!Array.isArray(generate_data.stop) || !generate_data.stop.length) {
        delete generate_data.stop;
    }

    // No secret: no key is sent.
    if (connection.secret !== null) generate_data.secret_id = connection.secret;

    if (connection.url && proxySupportedSources.includes(source)) {
        // The proxy password is the secret named by `secret_id`.
        generate_data.reverse_proxy = connection.url;
    }

    if (useLogprobs && logprobsSupportedSources.includes(source)) {
        generate_data.logprobs = 5;
    }

    const isVision = (m) => ['gpt', 'vision'].every(x => typeof m === 'string' && m.includes(x));
    if (gptSources.includes(source) && isVision(model)) {
        delete generate_data.logit_bias;
        delete generate_data.stop;
        delete generate_data.logprobs;
    }
    if (gptSources.includes(source) && /gpt-4.5/.test(model)) {
        delete generate_data.logprobs;
    }

    if (source === CHAT_COMPLETION_SOURCES.CLAUDE) {
        generate_data.top_k = Number(settings.top_k_openai);
        generate_data.use_sysprompt = settings.use_sysprompt;
        generate_data.stop = getStoppingStrings();
        // Start Reply With is sent as the prompt's last assistant message; impersonation uses `assistant_impersonation`.
        if (type === 'impersonate') generate_data.assistant_prefill = substituteNames(settings.assistant_impersonation, macroContext);
    }

    if (source === CHAT_COMPLETION_SOURCES.OPENROUTER) {
        generate_data.top_k = Number(settings.top_k_openai);
        generate_data.min_p = Number(settings.min_p_openai);
        generate_data.repetition_penalty = Number(settings.repetition_penalty_openai);
        generate_data.top_a = Number(settings.top_a_openai);
        generate_data.use_fallback = option(CONNECTION_OPENROUTER_USE_FALLBACK);
        generate_data.provider = option(CONNECTION_OPENROUTER_PROVIDERS);
        generate_data.quantizations = option(CONNECTION_OPENROUTER_QUANTIZATIONS);
        generate_data.allow_fallbacks = option(CONNECTION_OPENROUTER_ALLOW_FALLBACKS);
        generate_data.middleout = option(CONNECTION_OPENROUTER_MIDDLEOUT);
    }

    if (source === CHAT_COMPLETION_SOURCES.NANOGPT) {
        generate_data.nanogpt_provider = option(CONNECTION_NANOGPT_PROVIDER);
        generate_data.nanogpt_payg_override = option(CONNECTION_NANOGPT_PAYG_OVERRIDE);
    }

    if (source === CHAT_COMPLETION_SOURCES.FIREWORKS && type !== 'quiet') {
        generate_data.chat_id = chatId;
    }

    if ([CHAT_COMPLETION_SOURCES.MAKERSUITE, CHAT_COMPLETION_SOURCES.VERTEXAI].includes(source)) {
        const stopStringsLimit = 5;
        generate_data.top_k = Number(settings.top_k_openai);
        generate_data.stop = getStoppingStrings(stopStringsLimit).slice(0, stopStringsLimit).filter(x => x.length >= 1 && x.length <= 16);
        generate_data.use_sysprompt = settings.use_sysprompt;
        if (source === CHAT_COMPLETION_SOURCES.VERTEXAI) {
            generate_data.vertexai_auth_mode = option(CONNECTION_VERTEXAI_AUTH_MODE);
            generate_data.vertexai_region = option(CONNECTION_VERTEXAI_REGION);
            generate_data.vertexai_express_project_id = option(CONNECTION_VERTEXAI_EXPRESS_PROJECT_ID);
        }
    }

    if (source === CHAT_COMPLETION_SOURCES.MISTRALAI) {
        generate_data.safe_prompt = false;
        generate_data.stop = getStoppingStrings();
    }

    if (source === CHAT_COMPLETION_SOURCES.CUSTOM) {
        generate_data.custom_url = connection.url;
        generate_data.custom_include_body = substituteNames(option(CONNECTION_OPENAI_COMPATIBLE_INCLUDE_BODY), macroContext);
        generate_data.custom_exclude_body = substituteNames(option(CONNECTION_OPENAI_COMPATIBLE_EXCLUDE_BODY), macroContext);
        generate_data.custom_include_headers = substituteNames(option(CONNECTION_OPENAI_COMPATIBLE_INCLUDE_HEADERS), macroContext);
    }

    if (source === CHAT_COMPLETION_SOURCES.COHERE) {
        generate_data.top_p = clamp(Number(settings.top_p_openai), 0.01, 0.99);
        generate_data.top_k = Number(settings.top_k_openai);
        generate_data.frequency_penalty = clamp(Number(settings.freq_pen_openai), 0, 1);
        generate_data.presence_penalty = clamp(Number(settings.pres_pen_openai), 0, 1);
        generate_data.stop = getStoppingStrings(5);
    }

    if (source === CHAT_COMPLETION_SOURCES.PERPLEXITY) {
        generate_data.frequency_penalty = Number(settings.freq_pen_openai);
        generate_data.presence_penalty = Number(settings.pres_pen_openai);
        delete generate_data.stop;
    }

    if (source === CHAT_COMPLETION_SOURCES.GROQ) {
        delete generate_data.logprobs;
        delete generate_data.logit_bias;
        delete generate_data.top_logprobs;
        delete generate_data.n;
    }

    if (source === CHAT_COMPLETION_SOURCES.DEEPSEEK) {
        generate_data.top_p = generate_data.top_p || Number.EPSILON;
    }

    if (source === CHAT_COMPLETION_SOURCES.XAI) {
        if (model.includes('grok-3-mini')) {
            delete generate_data.presence_penalty;
            delete generate_data.frequency_penalty;
            delete generate_data.stop;
        } else {
            delete generate_data.reasoning_effort;
        }

        if (model.includes('grok-4') || model.includes('grok-code')) {
            delete generate_data.presence_penalty;
            delete generate_data.frequency_penalty;
            if (!model.includes('grok-4-fast-non-reasoning')) {
                delete generate_data.stop;
            }
        }
    }

    if (source === CHAT_COMPLETION_SOURCES.ELECTRONHUB) {
        generate_data.top_k = Number(settings.top_k_openai);
    }

    if (source === CHAT_COMPLETION_SOURCES.CHUTES) {
        generate_data.min_p = Number(settings.min_p_openai);
        generate_data.top_k = settings.top_k_openai > 0 ? Number(settings.top_k_openai) : undefined;
        generate_data.repetition_penalty = Number(settings.repetition_penalty_openai);
        generate_data.stop = getStoppingStrings();
    }

    if (source === CHAT_COMPLETION_SOURCES.ZAI) {
        generate_data.top_p = generate_data.top_p || 0.01;
        generate_data.stop = getStoppingStrings(1);
        generate_data.zai_endpoint = option(CONNECTION_ZAI_ENDPOINT) || ZAI_ENDPOINT.COMMON;
        delete generate_data.presence_penalty;
        delete generate_data.frequency_penalty;
    }

    if (source === CHAT_COMPLETION_SOURCES.POLLINATIONS) {
        generate_data.pollinations_endpoint = option(CONNECTION_POLLINATIONS_ENDPOINT) || POLLINATIONS_ENDPOINT.AUTHENTICATED;
    }

    if (source === CHAT_COMPLETION_SOURCES.SILICONFLOW) {
        generate_data.siliconflow_endpoint = option(CONNECTION_SILICONFLOW_ENDPOINT) || SILICONFLOW_ENDPOINT.GLOBAL;
    }

    if (source === CHAT_COMPLETION_SOURCES.MINIMAX) {
        generate_data.minimax_endpoint = option(CONNECTION_MINIMAX_ENDPOINT) || MINIMAX_ENDPOINT.GLOBAL;
        if (Number.isFinite(generate_data.temperature)) {
            generate_data.temperature = clamp(generate_data.temperature, Number.EPSILON, 1.0);
        }
    }

    if (source === CHAT_COMPLETION_SOURCES.WORKERS_AI) {
        generate_data.workers_ai_account_id = option(CONNECTION_WORKERS_AI_ACCOUNT_ID);
        generate_data.top_k = settings.top_k_openai > 0 ? Math.min(Number(settings.top_k_openai), 50) : undefined;
        generate_data.repetition_penalty = Number(settings.repetition_penalty_openai);
        generate_data.seed = settings.seed >= 1 ? Number(settings.seed) : undefined;
        generate_data.top_p = Math.max(Number(settings.top_p_openai), 0.001);
        delete generate_data.n;
        delete generate_data.logit_bias;
    }

    if (source === CHAT_COMPLETION_SOURCES.NANOGPT) {
        generate_data.top_k = Number(settings.top_k_openai);
        generate_data.min_p = Number(settings.min_p_openai);
        generate_data.repetition_penalty = Number(settings.repetition_penalty_openai);
        generate_data.top_a = Number(settings.top_a_openai);
    }

    if (source === CHAT_COMPLETION_SOURCES.MOONSHOT) {
        if (/kimi-k2.5/.test(model)) {
            delete generate_data.temperature;
            delete generate_data.top_p;
            delete generate_data.frequency_penalty;
            delete generate_data.presence_penalty;
        }
    }

    if (seedSupportedSources.includes(source) && settings.seed >= 0) {
        generate_data.seed = settings.seed;
    }

    if ([CHAT_COMPLETION_SOURCES.OPENAI, CHAT_COMPLETION_SOURCES.AZURE_OPENAI].includes(source) && /^(o1|o3|o4)/.test(model) ||
        (CHAT_COMPLETION_SOURCES.OPENROUTER === source && /^openai\/(o1|o3|o4)/.test(model))) {
        generate_data.max_completion_tokens = generate_data.max_tokens;
        delete generate_data.max_tokens;
        delete generate_data.logprobs;
        delete generate_data.top_logprobs;
        delete generate_data.stop;
        delete generate_data.logit_bias;
        delete generate_data.temperature;
        delete generate_data.top_p;
        delete generate_data.frequency_penalty;
        delete generate_data.presence_penalty;
        if (/^(openai\/)?(o1)/.test(model)) {
            generate_data.messages.forEach((msg) => {
                if (msg.role === 'system') {
                    msg.role = 'user';
                }
            });
            delete generate_data.n;
            delete generate_data.tools;
            delete generate_data.tool_choice;
        }
    }

    if (gptSources.includes(source) && /gpt-5/.test(model)) {
        generate_data.max_completion_tokens = generate_data.max_tokens;
        delete generate_data.max_tokens;
        delete generate_data.logprobs;
        delete generate_data.top_logprobs;
        if (/gpt-5-chat-latest/.test(model)) {
            delete generate_data.tools;
            delete generate_data.tool_choice;
        } else if (/gpt-5\.(1|2|3|4)/.test(model) && !/chat-latest/.test(model) && !generate_data.reasoning_effort) {
            delete generate_data.frequency_penalty;
            delete generate_data.presence_penalty;
            delete generate_data.logit_bias;
            delete generate_data.stop;
        } else {
            delete generate_data.temperature;
            delete generate_data.top_p;
            delete generate_data.frequency_penalty;
            delete generate_data.presence_penalty;
            delete generate_data.logit_bias;
            delete generate_data.stop;
        }
    }

    if (gptSources.includes(source) && /gpt-6(?:\.\d+)?-/.test(model)) {
        generate_data.max_completion_tokens = generate_data.max_tokens;
        delete generate_data.max_tokens;
        if (model.includes('gpt-6-astra') || model.includes('gpt-6.1-sol') || generate_data.reasoning_effort !== 'none') {
            delete generate_data.temperature;
            delete generate_data.top_p;
            delete generate_data.logprobs;
            delete generate_data.top_logprobs;
        }
    }

    if (/claude-(fable|opus-5|sonnet-5|haiku-5)/.test(model)) {
        delete generate_data.temperature;
        delete generate_data.top_p;
        delete generate_data.top_k;
        delete generate_data.frequency_penalty;
        delete generate_data.presence_penalty;
        if (source !== CHAT_COMPLETION_SOURCES.CLAUDE) {
            delete generate_data.reasoning_effort;
        }
    }

    if (jsonSchema) {
        generate_data.json_schema = jsonSchema;
    }

    return { generate_data, stream, canMultiSwipe };
}
