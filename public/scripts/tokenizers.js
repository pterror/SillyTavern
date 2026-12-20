import { localforage } from '../lib.js';
import { nai_settings } from '../script.js';
import { main_api } from './generation-params.js';
import { event_types, eventSource } from './events.js';
import { power_user } from './power-user.js';
import { chat_completion_sources, getChatCompletionModel, oai_settings } from './chat-completion-settings.js';
import { debounce } from './utils.js';
import { kai_settings } from './kai-settings.js';
import { textgen_types, textgenerationwebui_settings as textgen_settings, getTextGenServer, getTextGenModel } from './textgen-settings.js';
import { horde_settings } from './horde.js';
import { showTokenizerWarnings } from './tokenizer-notices.js';
import { getRequestHeaders } from './request-headers.js';
import { currentChatOwner, takeMessageCounts } from './chat-store.js';
import { countUnder, shownCard, shownTexts, takeTextCounts } from './text-counts.js';
import { TOKENIZER_CHOICES } from './tokenizer-choices.js';
import { PAGE_PATHS } from './upstream-paths.js';

const BYTES_PER_TOKEN = 3.35;
export const TOKENIZER_SUPPORTED_KEY = 'tokenizationSupported';

/**
 * Tokenizers backed by official tokenizer files. They have no named route: `getTextTokens` and `decodeTextTokens`
 * pass them to `/current/*` as `explicitTokenizer`, which the server honors for every API.
 */
const OFFICIAL_FILE_TOKENIZERS = {
    QWEN3: 'qwen3',
    LLAMA3_1: 'llama3_1',
    NEMO_TEKKEN: 'nemo_tekken',
    KIMI: 'kimi',
    QWEN2_VL: 'qwen2_vl',
    QWEN2_5: 'qwen2_5',
    QWEN3_5: 'qwen3_5',
    QWEN3_5_BASE: 'qwen3_5_base',
    QWEN3_8: 'qwen3_8',
    CODEQWEN1_5: 'codeqwen1_5',
    DEEPSEEK_V2: 'deepseek_v2',
    DEEPSEEK_V2_5: 'deepseek_v2_5',
    DEEPSEEK_R1: 'deepseek_r1',
    DEEPSEEK_V3_1: 'deepseek_v3_1',
    DEEPSEEK_V3_2: 'deepseek_v3_2',
    DEEPSEEK_V4: 'deepseek_v4',
    DEEPSEEK_V4_1: 'deepseek_v4_1',
    DEEPSEEK_R1_DISTILL_QWEN: 'deepseek_r1_distill_qwen',
    DEEPSEEK_R1_DISTILL_LLAMA: 'deepseek_r1_distill_llama',
    DEEPSEEK_R1_0528_QWEN3: 'deepseek_r1_0528_qwen3',
    GEMMA_4: 'gemma_4',
    GEMMA_4_ASSISTANT: 'gemma_4_assistant',
    GEMMA_3_IT: 'gemma_3_it',
    GEMMA_3_PT: 'gemma_3_pt',
    GEMMA_3N: 'gemma_3n',
    CODEGEMMA: 'codegemma',
    GEMMA_2_JPN: 'gemma_2_jpn',
    LLAMA3_1_BASE: 'llama3_1_base',
    LLAMA3_3: 'llama3_3',
    LLAMA4: 'llama4',
    LLAMA_GUARD_3_8B: 'llama_guard_3_8b',
    LLAMA_GUARD_3_11B_VISION: 'llama_guard_3_11b_vision',
    LLAMA_GUARD_2: 'llama_guard_2',
    LLAMA_GUARD_4: 'llama_guard_4',
    MISTRAL_7B_V0_3: 'mistral_7b_v0_3',
    MATHSTRAL: 'mathstral',
    MISTRAL_LARGE_2411: 'mistral_large_2411',
    MISTRAL_7B_V0_3_HF: 'mistral_7b_v0_3_hf',
    CODESTRAL_22B_HF: 'codestral_22b_hf',
    CODESTRAL_MAMBA_HF: 'codestral_mamba_hf',
    MATHSTRAL_HF: 'mathstral_hf',
    MISTRAL_LARGE_2411_HF: 'mistral_large_2411_hf',
    MINISTRAL_8B_2410_HF: 'ministral_8b_2410_hf',
    MINISTRAL_3_INSTRUCT_HF: 'ministral_3_instruct_hf',
    MINISTRAL_3_BASE_HF: 'ministral_3_base_hf',
    MISTRAL_SMALL_4_HF: 'mistral_small_4_hf',
    SHIELDSTRAL_HF: 'shieldstral_hf',
    MISTRAL_SMALL_3_HF: 'mistral_small_3_hf',
    COMMAND_A_VISION: 'command_a_vision',
    COMMAND_A_PLUS: 'command_a_plus',
    AYA_VISION_32B: 'aya_vision_32b',
    TINY_AYA: 'tiny_aya',
    TINY_AYA_BASE: 'tiny_aya_base',
    COMMAND_R_08_2024_HF: 'command_r_08_2024_hf',
    AYA_VISION_32B_HF: 'aya_vision_32b_hf',
    GLM_4_0414: 'glm_4_0414',
    GLM_4_5: 'glm_4_5',
    GLM_5: 'glm_5',
    GLM_EDGE: 'glm_edge',
    AUTOGLM_PHONE: 'autoglm_phone',
    KIMI_K2_BASE: 'kimi_k2_base',
    KIMI_K2_THINKING: 'kimi_k2_thinking',
    KIMI_K2_5: 'kimi_k2_5',
    KIMI_K3: 'kimi_k3',
    KIMI_VL: 'kimi_vl',
    MOONLIGHT: 'moonlight',
    MINIMAX_TEXT_01: 'minimax_text_01',
    MINIMAX_M1: 'minimax_m1',
    MINIMAX_M2: 'minimax_m2',
    MINIMAX_M3: 'minimax_m3',
    GPT_OSS: 'gpt_oss',
    PHI_1: 'phi_1',
    PHI_3_HF: 'phi_3_hf',
    PHI_3_SMALL: 'phi_3_small',
    PHI_3_VISION: 'phi_3_vision',
    PHI_4: 'phi_4',
    PHI_4_MINI: 'phi_4_mini',
    PHI_4_MULTIMODAL: 'phi_4_multimodal',
    PHI_4_REASONING: 'phi_4_reasoning',
    PHI_4_REASONING_VISION: 'phi_4_reasoning_vision',
    NEMOTRON_4: 'nemotron_4',
    LLAMA_3_1_NEMOTRON_51B: 'llama_3_1_nemotron_51b',
    NEMOTRON_H: 'nemotron_h',
    LLAMA_3_1_NEMOTRON_NANO_VL: 'llama_3_1_nemotron_nano_vl',
    ACEREASON_NEMOTRON_1_1: 'acereason_nemotron_1_1',
    NEMOTRON_NANO_12B_V2_VL: 'nemotron_nano_12b_v2_vl',
    NEMOTRON_3: 'nemotron_3',
};

const tokenizers = {
    NONE: 'none',
    GPT2: 'gpt2',
    OPENAI: 'openai',
    LLAMA: 'llama',
    NERD: 'nerd',
    NERD2: 'nerd2',
    API_CURRENT: 'api_current',
    MISTRAL: 'mistral',
    YI: 'yi',
    API_TEXTGENERATIONWEBUI: 'api_textgenerationwebui',
    API_KOBOLD: 'api_kobold',
    CLAUDE: 'claude',
    LLAMA3: 'llama3',
    GEMMA: 'gemma',
    JAMBA: 'jamba',
    QWEN2: 'qwen2',
    COMMAND_R: 'command_r',
    NEMO: 'nemo',
    DEEPSEEK: 'deepseek',
    COMMAND_A: 'command_a',
    BEST_MATCH: 'best_match',
    ...OFFICIAL_FILE_TOKENIZERS,
};

/**
 * @param {string} [api]
 * @returns {boolean}
 */
function isOpenAiApi(api = main_api) {
    return api === 'openai';
}

/**
 * A list of Text Completion sources that support remote tokenization.
 * Populated in initTokenziers due to circular dependencies.
 * @type {string[]}
 */
const TEXTGEN_TOKENIZERS = [];

const TOKENIZER_URLS = {
    [tokenizers.GPT2]: {
        encode: '/api/tokenizers/gpt2/encode',
        decode: '/api/tokenizers/gpt2/decode',
        count: '/api/tokenizers/gpt2/encode',
    },
    [tokenizers.OPENAI]: {
        encode: '/api/tokenizers/openai/encode',
        decode: '/api/tokenizers/openai/decode',
        count: '/api/tokenizers/openai/encode',
    },
    [tokenizers.LLAMA]: {
        encode: '/api/tokenizers/llama/encode',
        decode: '/api/tokenizers/llama/decode',
        count: '/api/tokenizers/llama/encode',
    },
    [tokenizers.NERD]: {
        encode: '/api/tokenizers/nerdstash/encode',
        decode: '/api/tokenizers/nerdstash/decode',
        count: '/api/tokenizers/nerdstash/encode',
    },
    [tokenizers.NERD2]: {
        encode: '/api/tokenizers/nerdstash_v2/encode',
        decode: '/api/tokenizers/nerdstash_v2/decode',
        count: '/api/tokenizers/nerdstash_v2/encode',
    },
    [tokenizers.MISTRAL]: {
        encode: '/api/tokenizers/mistral/encode',
        decode: '/api/tokenizers/mistral/decode',
        count: '/api/tokenizers/mistral/encode',
    },
    [tokenizers.YI]: {
        encode: '/api/tokenizers/yi/encode',
        decode: '/api/tokenizers/yi/decode',
        count: '/api/tokenizers/yi/encode',
    },
    [tokenizers.CLAUDE]: {
        encode: '/api/tokenizers/claude/encode',
        decode: '/api/tokenizers/claude/decode',
        count: '/api/tokenizers/claude/encode',
    },
    [tokenizers.LLAMA3]: {
        encode: '/api/tokenizers/llama3/encode',
        decode: '/api/tokenizers/llama3/decode',
        count: '/api/tokenizers/llama3/encode',
    },
    [tokenizers.GEMMA]: {
        encode: '/api/tokenizers/gemma/encode',
        decode: '/api/tokenizers/gemma/decode',
        count: '/api/tokenizers/gemma/encode',
    },
    [tokenizers.JAMBA]: {
        encode: '/api/tokenizers/jamba/encode',
        decode: '/api/tokenizers/jamba/decode',
        count: '/api/tokenizers/jamba/encode',
    },
    [tokenizers.QWEN2]: {
        encode: '/api/tokenizers/qwen2/encode',
        decode: '/api/tokenizers/qwen2/decode',
        count: '/api/tokenizers/qwen2/encode',
    },
    [tokenizers.COMMAND_R]: {
        encode: '/api/tokenizers/command-r/encode',
        decode: '/api/tokenizers/command-r/decode',
        count: '/api/tokenizers/command-r/encode',
    },
    [tokenizers.COMMAND_A]: {
        encode: '/api/tokenizers/command-a/encode',
        decode: '/api/tokenizers/command-a/decode',
        count: '/api/tokenizers/command-a/encode',
    },
    [tokenizers.NEMO]: {
        encode: '/api/tokenizers/nemo/encode',
        decode: '/api/tokenizers/nemo/decode',
        count: '/api/tokenizers/nemo/encode',
    },
    [tokenizers.DEEPSEEK]: {
        encode: '/api/tokenizers/deepseek/encode',
        decode: '/api/tokenizers/deepseek/decode',
        count: '/api/tokenizers/deepseek/encode',
    },
};

const textEncoder = new TextEncoder();

/** @type {Map<string, number[]|null>} */
const idCache = new Map();


/** @type {Set<() => void>} */
const tokenizerChangeListeners = new Set();

/**
 * Guesstimates the token count for a string.
 * @param {string} str String to tokenize.
 * @returns {number} Token count.
 */
function guesstimate(str) {
    const byteLength = textEncoder.encode(str).length;
    return Math.ceil(byteLength / BYTES_PER_TOKEN);
}

export async function saveTokenCache() {}

async function removeStoredTokenCache() {
    try {
        await localforage.createInstance({ name: 'SillyTavern_ChatCompletions' }).removeItem('tokenCache');
    } catch (e) {
        console.log('removeStoredTokenCache: failed to remove tokenCache', e);
    }
}

/**
 * @typedef {object} Tokenizer
 * @property {string} tokenizerId - The id of the tokenizer option
 * @property {string} tokenizerKey - Internal name/key of the tokenizer, its id
 * @property {string} tokenizerName - Human-readable detailed name of the tokenizer (as displayed in the UI)
 */

/**
 * @typedef {object} CurrentTokenizer
 * @property {string} id
 * @property {string} name
 * @property {string} [model]
 * @property {'remote'|'local'|'unknown'|'none'|'fallback'|'failed'} basis
 * @property {string} key
 * @property {{ dropped?: { one: string, many: string }, trimEstimate?: string, unknownModel?: string }} [messages]
 */

/**
 * @param {string} type
 * @returns {string}
 */
function getTextgenModelSetting(type) {
    if (type === textgen_types.OLLAMA) {
        return textgen_settings.ollama_model ?? '';
    }
    return getTextGenModel({ ...textgen_settings, type }) ?? '';
}

/**
 * The tokenizer the setting `tokenizer` names, when it is one of `tokenizers`.
 * @returns {string | undefined}
 */
function tokenizerSetting() {
    return Object.values(tokenizers).find(id => id === power_user.tokenizer);
}

/**
 * @param {string} type
 */
function getTextgenTokenizerState(type) {
    return {
        api: 'textgenerationwebui',
        type,
        url: getTextGenServer(type),
        model: getTextgenModelSetting(type),
        tokenizerSetting: tokenizerSetting(),
    };
}

/**
 * @param {string} [api]
 * @returns {object|null}
 */
export function getTokenizerState(api = main_api) {
    switch (api) {
        case 'textgenerationwebui':
            return getTextgenTokenizerState(textgen_settings.type);
        case 'kobold':
            return { api, url: kai_settings.api_server ?? '', tokenizerSetting: tokenizerSetting() };
        case 'novel':
            return { api, model: nai_settings.model_novel ?? '', tokenizerSetting: tokenizerSetting() };
        case 'koboldhorde':
            return { api, hordeModels: Array.isArray(horde_settings.models) ? horde_settings.models : [], tokenizerSetting: tokenizerSetting() };
        case 'openai': {
            const source = oai_settings.chat_completion_source;
            const url = source === chat_completion_sources.CUSTOM ? { url: oai_settings.custom_url ?? '' } : {};
            return { api, source, ...url, model: getChatCompletionModel() ?? '', tokenizerSetting: tokenizerSetting() };
        }
        default:
            return null;
    }
}

/** @type {{ stateKey: string, tokenizer: CurrentTokenizer } | null} */
let rememberedTokenizer = null;

/**
 * @param {string} stateKey
 * @param {CurrentTokenizer} tokenizer
 * @returns {boolean}
 */
function rememberTokenizer(stateKey, tokenizer) {
    if (!tokenizer || typeof tokenizer !== 'object' || stateKey !== JSON.stringify(getTokenizerState())) {
        return false;
    }
    const previous = rememberedTokenizer?.tokenizer;
    const changed = !previous || previous.key !== tokenizer.key || previous.id !== tokenizer.id;
    if (changed) {
        idCache.clear();
        tokenizerChangeListeners.forEach(listener => listener());
    }
    rememberedTokenizer = { stateKey, tokenizer };
    return true;
}

/**
 * @returns {CurrentTokenizer|null}
 */
function getRememberedTokenizer() {
    if (rememberedTokenizer && rememberedTokenizer.stateKey === JSON.stringify(getTokenizerState())) {
        return rememberedTokenizer.tokenizer;
    }
    return null;
}

/**
 * @returns {CurrentTokenizer|null}
 */
export function getRememberedTokenizerDescription() {
    return getRememberedTokenizer();
}

const ROUTES_WITH_NOTICES = new Set(['count', 'encode', 'trim']);

/**
 * @param {any} data
 */
function showResponseWarnings(data) {
    if (!Array.isArray(data?.warnings) || data.warnings.length === 0) {
        return;
    }
    try {
        showTokenizerWarnings(data?.warnings);
    } catch (error) {
        console.error('showResponseWarnings: showTokenizerWarnings failed', error);
    }
}

/**
 * @param {string} route
 * @param {object} body
 * @param {boolean} async
 * @param {Record<string, string>} [headers]
 * @returns {any}
 */
function postCurrent(route, body, async, headers = undefined) {
    const request = {
        async,
        type: 'POST',
        url: `/api/tokenizers/current/${route}`,
        ...(headers ? { headers } : {}),
        data: JSON.stringify(body),
        dataType: 'json',
        contentType: 'application/json',
    };
    const notify = ROUTES_WITH_NOTICES.has(route);
    if (async) {
        return Promise.resolve(jQuery.ajax(request)).then((data) => {
            if (notify) showResponseWarnings(data);
            return data;
        }, (error) => {
            console.error(`Tokenizer request /current/${route} failed`, error);
            return null;
        });
    }
    let data = null;
    jQuery.ajax({
        ...request,
        success: (response) => { data = response; },
        error: (_xhr, _status, error) => console.error(`Tokenizer request /current/${route} failed`, error),
    });
    if (notify) showResponseWarnings(data);
    return data;
}

/**
 * @param {object|null} state
 * @returns {CurrentTokenizer|null}
 */
function askTokenizerSync(state) {
    if (!state) {
        return null;
    }
    const stateKey = JSON.stringify(state);
    const data = postCurrent('tokenizer', { state }, false);
    rememberTokenizer(stateKey, data?.tokenizer);
    return data?.tokenizer ?? null;
}

/**
 * @returns {CurrentTokenizer|null}
 */
function getCurrentTokenizerSync() {
    return getRememberedTokenizer() ?? askTokenizerSync(getTokenizerState());
}

/** @type {string|null} */
let refreshedKey = null;

/**
 * Asks the server for the tokenizer the current settings select. If its `counts_key` differs from `refreshedKey`, the
 * response carries recounts of everything displayed (chat messages, card fields, `shownTexts()` including drafts), and
 * `countUnder` hides counts from the previous tokenizer.
 */
async function refreshCurrentTokenizer() {
    const state = getTokenizerState();
    if (!state) {
        return;
    }
    const stateKey = JSON.stringify(state);
    const owner = currentChatOwner();
    const card = shownCard()?.avatar() ?? null;
    const data = await postCurrent('tokenizer', {
        state,
        ...(owner ? { displayed_chat: owner } : {}),
        ...(card ? { displayed_card: card } : {}),
        shown_texts: shownTexts(),
        counts_key: refreshedKey,
    }, true, getRequestHeaders());
    if (typeof data?.counts_key === 'string') refreshedKey = data.counts_key;
    rememberTokenizer(stateKey, data?.tokenizer);
    if (typeof data?.counts_key === 'string') countUnder(data.counts_key);
    if (data?.text_counts) takeTextCounts({ ...data.text_counts, tokenizer: data.tokenizer });
    if (data?.card_token_counts) shownCard()?.take({ ...data.card_token_counts, tokenizer: data.tokenizer });
    takeMessageCounts(data?.message_counts);
}

const refreshCurrentTokenizerDebounced = debounce(() => refreshCurrentTokenizer());

/**
 * @param {string} [api]
 * @returns {string}
 */
export function showTrimEstimateWarning() {
    const tokenizer = getRememberedTokenizer();
    if (tokenizer?.basis !== 'failed') {
        return;
    }
    const message = tokenizer.messages?.trimEstimate;
    if (typeof message !== 'string') {
        console.warn('showTrimEstimateWarning: prompt trimmed using an estimated token count');
        return;
    }
    showTokenizerWarnings([{ kind: 'trim-estimate', key: tokenizer.key, message }]);
}

/**
 * @param {string} api
 * @param {CurrentTokenizer|null} tokenizer
 * @returns {Tokenizer}
 */
function toFriendlyTokenizer(api, tokenizer) {
    if (api === 'openai') {
        return { tokenizerName: tokenizer?.model ?? getChatCompletionModel() ?? '', tokenizerKey: tokenizers.OPENAI, tokenizerId: tokenizers.OPENAI };
    }

    const tokenizerId = tokenizer?.id ?? tokenizers.NONE;
    const tokenizerName = tokenizer?.name ?? TOKENIZER_CHOICES.find(choice => choice.value === tokenizers.NONE)?.label ?? '';
    return { tokenizerName, tokenizerKey: tokenizerId, tokenizerId };
}

/**
 * Gets the friendly name of the current tokenizer.
 * @param {string} forApi API to get the tokenizer for. Defaults to the main API.
 * @returns {Tokenizer} Tokenizer info
 */
export function getFriendlyTokenizerName(forApi) {
    if (!forApi) {
        forApi = main_api;
    }

    if (forApi === 'openai') {
        return toFriendlyTokenizer('openai', isOpenAiApi() ? getCurrentTokenizerSync() : askTokenizerSync(getTokenizerState('openai')));
    }

    return toFriendlyTokenizer(forApi, forApi === main_api ? getCurrentTokenizerSync() : askTokenizerSync(getTokenizerState(forApi)));
}

/**
 * Gets the tokenizer the server resolves for an API.
 * @param {string} forApi API to get the tokenizer for. Defaults to the main API.
 * @returns {string} Tokenizer type.
 */
export function getTokenizerBestMatch(forApi) {
    if (!forApi) {
        forApi = main_api;
    }

    if (forApi === 'openai') {
        return tokenizers.NONE;
    }

    const tokenizer = forApi === main_api ? getCurrentTokenizerSync() : askTokenizerSync(getTokenizerState(forApi));
    return tokenizer?.id ?? tokenizers.NONE;
}

/**
 * Counts `texts` on the server with the selected connection's tokenizer, via `/api/tokenizers/count`. Falls back to
 * `guesstimate` on failure.
 * @param {string[]} texts
 * @returns {Promise<{ counts: number[], tokenizer: CurrentTokenizer|null, key: string|null }>} `key` is the tokenizer's
 *   `countingKey` (as in `/current/tokenizer` responses); null for an estimate
 */
export async function countWithConnection(texts) {
    try {
        const response = await fetch('/api/tokenizers/count', {
            method: 'POST',
            headers: getRequestHeaders(),
            body: JSON.stringify({ texts }),
        });
        const tokenCounts = response.ok ? await response.json() : null;
        showResponseWarnings(tokenCounts);
        const counts = Array.isArray(tokenCounts?.counts) ? tokenCounts.counts.map(Number) : texts.map(text => guesstimate(text));
        const tokenizer = tokenCounts?.tokenizer ?? null;
        if (tokenizer) rememberTokenizer(JSON.stringify(getTokenizerState()), tokenizer);
        return { counts, tokenizer, key: typeof tokenCounts?.key === 'string' ? tokenCounts.key : null };
    } catch (error) {
        console.error('countWithConnection: request failed:', error);
        return { counts: texts.map(text => guesstimate(text)), tokenizer: null, key: null };
    }
}

/**
 * @returns {string}
 */
export function getTokenizerModel() {
    const tokenizer = isOpenAiApi() ? getCurrentTokenizerSync() : askTokenizerSync(getTokenizerState('openai'));
    return tokenizer?.model ?? getChatCompletionModel() ?? '';
}

/**
 * Calls the underlying tokenizer model to encode a string to tokens.
 * @param {string} endpoint API endpoint.
 * @param {string} str String to tokenize.
 * @returns {number[]} Array of token ids.
 */
function getTextTokensFromServer(endpoint, str) {
    let ids = [];
    jQuery.ajax({
        async: false,
        type: 'POST',
        url: endpoint,
        data: JSON.stringify({ text: str }),
        dataType: 'json',
        contentType: 'application/json',
        success: function (data) {
            ids = data.ids;

            if (Array.isArray(data.chunks)) {
                Object.defineProperty(ids, 'chunks', { value: data.chunks });
            }
        },
    });
    return ids;
}

/**
 * Encodes `str` with the current state's tokenizer via `/current/encode` and remembers the tokenizer in the response.
 * @param {string} str String to tokenize.
 * @returns {{ ids: number[], chunks: string[]|null, tokenizer: CurrentTokenizer|null }} `ids` is empty when the
 *   tokenizer can't encode; `chunks` is null when not returned
 */
export function encodeCurrentTokens(str) {
    const state = getTokenizerState();
    if (!state) {
        return { ids: [], chunks: null, tokenizer: null };
    }
    const data = postCurrent('encode', { state, texts: [str] }, false);
    rememberTokenizer(JSON.stringify(state), data?.tokenizer);
    return {
        ids: Array.isArray(data?.ids?.[0]) ? data.ids[0] : [],
        chunks: Array.isArray(data?.chunks?.[0]) ? data.chunks[0] : null,
        tokenizer: data?.tokenizer ?? null,
    };
}

/**
 * Encodes `str` with the current state's tokenizer via `/current/encode`.
 * @param {string} str String to tokenize.
 * @returns {number[]} Token ids; empty when the tokenizer can't encode.
 */
function getTextTokensFromCurrent(str) {
    return encodeCurrentTokens(str).ids;
}

/** @type {string[]} */
const REGISTRY_TOKENIZERS = Object.values(OFFICIAL_FILE_TOKENIZERS);

/**
 * Encodes `str` with `tokenizerType` via `/current/encode` as `explicitTokenizer`. Not remembered, since it isn't
 * the current state's tokenizer.
 * @param {string} tokenizerType A REGISTRY_TOKENIZERS value.
 * @param {string} str String to tokenize.
 * @returns {number[]} Token ids, with a `chunks` property when returned (same shape as the named routes).
 */
function getTextTokensFromExplicit(tokenizerType, str) {
    const state = getTokenizerState();
    if (!state) {
        return [];
    }
    const data = postCurrent('encode', { state, texts: [str], explicitTokenizer: tokenizerType }, false);
    const ids = Array.isArray(data?.ids?.[0]) ? data.ids[0] : [];
    if (Array.isArray(data?.chunks?.[0])) {
        Object.defineProperty(ids, 'chunks', { value: data.chunks[0] });
    }
    return ids;
}

/**
 * Decodes `ids` with `tokenizerType` via `/current/decode` as `explicitTokenizer`. Not remembered, since it isn't
 * the current state's tokenizer.
 * @param {string} tokenizerType A REGISTRY_TOKENIZERS value.
 * @param {number[]} ids Array of token ids
 * @returns {({ text: string, chunks: string[] })} Decoded token text and chunks. Empty on failure.
 */
function decodeTextTokensFromExplicit(tokenizerType, ids) {
    const state = getTokenizerState();
    if (!state) {
        return { text: '', chunks: [] };
    }
    const data = postCurrent('decode', { state, ids, explicitTokenizer: tokenizerType }, false);
    return { text: typeof data?.text === 'string' ? data.text : '', chunks: Array.isArray(data?.chunks) ? data.chunks : [] };
}

/**
 * Calls the underlying tokenizer model to decode token ids to text.
 * @param {string} endpoint API endpoint.
 * @param {number[]} ids Array of token ids
 * @returns {({ text: string, chunks?: string[] })} Decoded token text as a single string and individual chunks (if available).
 */
function decodeTextTokensFromServer(endpoint, ids) {
    let text = '';
    let chunks = [];
    jQuery.ajax({
        async: false,
        type: 'POST',
        url: endpoint,
        data: JSON.stringify({ ids: ids }),
        dataType: 'json',
        contentType: 'application/json',
        success: function (data) {
            text = data.text;
            chunks = data.chunks;
        },
    });
    return { text, chunks };
}

/**
 * Encodes a string to tokens using the server API.
 * @param {string} tokenizerType Tokenizer type.
 * @param {string} str String to tokenize.
 * @returns {number[]} Array of token ids.
 */
export function getTextTokens(tokenizerType, str) {
    switch (tokenizerType) {
        case tokenizers.API_CURRENT:
        case tokenizers.API_TEXTGENERATIONWEBUI:
        case tokenizers.API_KOBOLD:
            return getTextTokensFromCurrent(str);
        default: {
            if (REGISTRY_TOKENIZERS.includes(tokenizerType)) {
                return getTextTokensFromExplicit(tokenizerType, str);
            }
            const tokenizerEndpoints = TOKENIZER_URLS[tokenizerType];
            if (!tokenizerEndpoints) {
                console.warn('Unknown tokenizer type', tokenizerType);
                return [];
            }
            let endpointUrl = tokenizerEndpoints.encode;
            if (!endpointUrl) {
                console.warn('This tokenizer type does not support encoding', tokenizerType);
                return [];
            }
            if (tokenizerType === tokenizers.OPENAI) {
                endpointUrl += `?model=${getTokenizerModel()}`;
            }
            return getTextTokensFromServer(endpointUrl, str);
        }
    }
}

/**
 * Decodes token ids to text using the server API.
 * @param {string} tokenizerType Tokenizer type.
 * @param {number[]} ids Array of token ids
 * @returns {({ text: string, chunks?: string[] })} Decoded token text as a single string and individual chunks (if available).
 */
export function decodeTextTokens(tokenizerType, ids) {
    // Currently, neither remote API can decode, but this may change in the future. Put this guard here to be safe
    if (tokenizerType === tokenizers.API_CURRENT) {
        return decodeTextTokens(tokenizers.NONE, ids);
    }
    if (REGISTRY_TOKENIZERS.includes(tokenizerType)) {
        return decodeTextTokensFromExplicit(tokenizerType, ids);
    }
    const tokenizerEndpoints = TOKENIZER_URLS[tokenizerType];
    if (!tokenizerEndpoints) {
        console.warn('Unknown tokenizer type', tokenizerType);
        return { text: '', chunks: [] };
    }
    let endpointUrl = tokenizerEndpoints.decode;
    if (!endpointUrl) {
        console.warn('This tokenizer type does not support decoding', tokenizerType);
        return { text: '', chunks: [] };
    }
    if (tokenizerType === tokenizers.OPENAI) {
        endpointUrl += `?model=${getTokenizerModel()}`;
    }
    return decodeTextTokensFromServer(endpointUrl, ids);
}

/**
 * @param {number[]} ids
 * @param {string} [api]
 * @returns {({ text: string, chunks: string[] })}
 */
export function decodeCurrentTokens(ids, api = main_api) {
    const state = getTokenizerState(api);
    if (!state) {
        return { text: '', chunks: [] };
    }
    const data = postCurrent('decode', { state, ids }, false);
    rememberTokenizer(JSON.stringify(state), data?.tokenizer);
    return { text: typeof data?.text === 'string' ? data.text : '', chunks: Array.isArray(data?.chunks) ? data.chunks : [] };
}

/**
 * @param {string} text
 * @param {number} limit
 * @param {string} direction
 * @returns {Promise<{ text: string, tokenizer: CurrentTokenizer|null }|null>}
 */
export async function trimCurrentTokens(text, limit, direction) {
    const state = getTokenizerState();
    if (!state) {
        return null;
    }
    const data = await postCurrent('trim', { state, text, limit, direction }, true);
    rememberTokenizer(JSON.stringify(state), data?.tokenizer);
    if (typeof data?.text !== 'string') {
        return null;
    }
    return { text: data.text, tokenizer: data.tokenizer ?? null };
}

/**
 * Refreshes the current tokenizer when the connection's type, address or model (Horde's models) changes.
 * @param {import('/ui/entry.js').NewUi['settings']} settings
 */
export function followTokenizerConnection(settings) {
    const paths = ['connection/type', 'connection/url', 'connection/model', 'connection/horde/models'].flatMap(name => PAGE_PATHS[name]);
    settings.watch(paths, refreshCurrentTokenizerDebounced);
}

export async function initTokenizers() {
    TEXTGEN_TOKENIZERS.push(
        textgen_types.OOBA,
        textgen_types.TABBY,
        textgen_types.KOBOLDCPP,
        textgen_types.LLAMACPP,
        textgen_types.VLLM,
        textgen_types.APHRODITE,
    );

    for (const event of [
        event_types.ONLINE_STATUS_CHANGED,
        event_types.CHATCOMPLETION_SOURCE_CHANGED,
        event_types.CHATCOMPLETION_MODEL_CHANGED,
    ]) {
        eventSource.on(event, () => refreshCurrentTokenizer());
    }
    $(document).on('change', '#tokenizer', () => refreshCurrentTokenizer());

    void removeStoredTokenCache();
    void refreshCurrentTokenizer();
}
