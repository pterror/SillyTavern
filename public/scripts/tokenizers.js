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
import { countUnder, shownTexts, takeTextCounts } from './text-counts.js';
import { OFFICIAL_TOKENIZER_IDS } from './official-tokenizers.js';
import { PAGE_PATHS } from './upstream-paths.js';

const BYTES_PER_TOKEN = 3.35;
export const TOKENIZER_SUPPORTED_KEY = 'tokenizationSupported';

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
    ...OFFICIAL_TOKENIZER_IDS,
};

const textEncoder = new TextEncoder();

/**
 * Guesstimates the token count for a string.
 * @param {string} str String to tokenize.
 * @returns {number} Token count.
 */
function guesstimate(str) {
    const byteLength = textEncoder.encode(str).length;
    return Math.ceil(byteLength / BYTES_PER_TOKEN);
}

async function removeStoredTokenCache() {
    try {
        await localforage.createInstance({ name: 'SillyTavern_ChatCompletions' }).removeItem('tokenCache');
    } catch (e) {
        console.log('removeStoredTokenCache: failed to remove tokenCache', e);
    }
}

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

/** @type {string|null} */
let refreshedKey = null;

/**
 * Asks the server for the tokenizer the current settings select. If its `counts_key` differs from `refreshedKey`, the
 * response carries recounts of `shownTexts()`, and
 * `countUnder` hides counts from the previous tokenizer.
 */
async function refreshCurrentTokenizer() {
    const state = getTokenizerState();
    if (!state) {
        return;
    }
    let data;
    try {
        data = await jQuery.ajax({
            type: 'POST',
            url: '/api/tokenizers/current/tokenizer',
            headers: getRequestHeaders(),
            data: JSON.stringify({ state, shown_texts: shownTexts(), counts_key: refreshedKey }),
            dataType: 'json',
            contentType: 'application/json',
        });
    } catch (error) {
        console.error('Could not ask for the current tokenizer:', error);
        return;
    }
    if (typeof data?.counts_key === 'string') refreshedKey = data.counts_key;
    if (typeof data?.counts_key === 'string') countUnder(data.counts_key);
    if (data?.text_counts) takeTextCounts({ ...data.text_counts, tokenizer: data.tokenizer });
}

const refreshCurrentTokenizerDebounced = debounce(() => refreshCurrentTokenizer());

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
        return { counts, tokenizer, key: typeof tokenCounts?.key === 'string' ? tokenCounts.key : null };
    } catch (error) {
        console.error('countWithConnection: request failed:', error);
        return { counts: texts.map(text => guesstimate(text)), tokenizer: null, key: null };
    }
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
