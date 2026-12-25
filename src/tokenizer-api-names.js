import { CHAT_COMPLETION_SOURCES } from './constants.js';

/** @typedef {import('./tokenizer-model-map.js').MapResult} MapResult */

/**
 * Prefixes the npm `tiktoken` package lacks, each with a model of the same encoding that it knows.
 * Source: `MODEL_PREFIX_TO_ENCODING` in
 * https://github.com/openai/tiktoken/blob/79dc2c0533685b893616c78160b5d9e40876e724/tiktoken/model.py
 * @type {ReadonlyArray<readonly [prefix: string, knownModel: string]>}
 */
const OPENAI_PREFIXES = [
    ['o1-', 'o1'],
    ['o3-', 'o3'],
    ['o4-mini-', 'o4-mini'],
    ['gpt-5', 'gpt-5'],
    ['gpt-4.5-', 'gpt-4o'],
    ['gpt-4.1-', 'gpt-4.1'],
    ['chatgpt-4o-', 'gpt-4o'],
    ['gpt-4o-', 'gpt-4o'],
    ['gpt-4-', 'gpt-4'],
    ['gpt-3.5-turbo-', 'gpt-3.5-turbo'],
    ['gpt-35-turbo-', 'gpt-3.5-turbo'],
    ['ft:gpt-4o', 'gpt-4o'],
    ['ft:gpt-4', 'gpt-4'],
    ['ft:gpt-3.5-turbo', 'gpt-3.5-turbo'],
];

const OPENAI_NAMES = ['o1', 'o3', 'o4-mini', 'gpt-4.1', 'gpt-4o', 'gpt-4', 'gpt-3.5-turbo'];

/**
 * Whole names only: Google gives the tokenizer per model, and an unlisted one may have another.
 * Source: https://github.com/googleapis/python-genai/blob/a758a472b2173203ebfb2983f292a1f1dbac8d11/google/genai/_local_tokenizer_loader.py
 * (its `gemma3` file has the content of the `gemma-3-it` entry's)
 */
const GEMINI_TOKENIZERS = new Map([
    ...[
        'gemini-2.0-flash', 'gemini-2.0-flash-001', 'gemini-2.0-flash-lite', 'gemini-2.0-flash-lite-001',
        'gemini-2.5-pro', 'gemini-2.5-pro-preview-06-05', 'gemini-2.5-pro-preview-05-06', 'gemini-2.5-pro-exp-03-25',
        'gemini-2.5-flash', 'gemini-2.5-flash-preview-05-20', 'gemini-2.5-flash-preview-04-17', 'gemini-live-2.5-flash',
        'gemini-2.5-flash-lite', 'gemini-2.5-flash-lite-preview-06-17',
        'gemini-3-pro-preview', 'gemini-3-flash-preview',
    ].map(name => /** @type {const} */ ([name, 'gemma-3-it'])),
    ...[
        'gemini-3.1-pro-preview', 'gemini-3.1-flash-lite', 'gemini-3.5-flash',
    ].map(name => /** @type {const} */ ([name, 'gemma-4'])),
]);

/**
 * DeepSeek's API documentation offers one tokenizer file for its API; for text without special tokens it gives the same
 * ids as both entries here, which are the files of the models behind the names.
 * Sources: https://api-docs.deepseek.com/quick_start/token_usage, https://api-docs.deepseek.com/quick_start/pricing
 * @param {string} name
 * @returns {MapResult|null}
 */
function deepSeekApiTokenizer(name) {
    if (name === 'deepseek-v4-pro') return { source: 'deepseek-v4' };
    return ['deepseek-flash', 'deepseek-v4-flash', 'deepseek-v4-flash-vision-exp'].includes(name) ? { source: 'deepseek-v4.1' } : null;
}

/**
 * `model` lowercased, without the parts a service adds around the maker's own name: `google/…`, `models/…`, `…:batch`.
 * @param {string} model
 * @returns {string}
 */
function makerName(model) {
    const name = model.toLowerCase().replace(/^(?:openai|google|models)\//, '');
    return name.startsWith('ft:') ? name : name.replace(/:[^:]*$/, '');
}

/**
 * The tokenizer that a model's maker states for an API model name.
 * @param {string|null|undefined} model
 * @param {{ api: string, source?: string }} state
 * @returns {MapResult|null}
 */
export function lookupApiTokenizer(model, state) {
    const name = makerName(String(model ?? ''));
    if (state.api === 'openai' && state.source === CHAT_COMPLETION_SOURCES.DEEPSEEK) {
        return deepSeekApiTokenizer(name);
    }
    const gemini = GEMINI_TOKENIZERS.get(name);
    if (gemini) {
        return { source: gemini };
    }
    if (name.includes('/')) {
        // Another maker's model, whose name can start like OpenAI's: `O1-OPEN/OpenO1-LLama-8B-v0.1`.
        return null;
    }
    const known = OPENAI_NAMES.includes(name) ? name : OPENAI_PREFIXES.find(([prefix]) => name.startsWith(prefix))?.[1];
    return known ? { tiktoken: known } : null;
}

/**
 * @typedef {object} UnpublishedTokenizer
 * @property {string} maker
 * @property {string} family
 * @property {RegExp} names tested on the lowercased model name, and only once no tokenizer was found for it
 * @property {string} source where the maker says so, or where its tokenizers would be listed
 * @property {string} finding what `source` says
 */

/**
 * Families whose makers publish no tokenizer to count with offline, so that their counts stay estimates.
 * @type {readonly UnpublishedTokenizer[]}
 */
export const UNPUBLISHED_TOKENIZERS = Object.freeze([
    {
        maker: 'Anthropic',
        family: 'Claude 3 and later',
        names: /claude(?!-(?:v?[12](?:$|[^\d])|instant))/,
        source: 'https://github.com/anthropics/anthropic-tokenizer-typescript',
        finding: 'The published tokenizer is "no longer accurate" as of Claude 3. Only the API counts exactly.',
    },
    {
        maker: 'OpenAI',
        family: 'this model',
        names: /^(?:~?openai\/)?gpt-(?!oss)/,
        source: 'https://github.com/openai/tiktoken/blob/79dc2c0533685b893616c78160b5d9e40876e724/tiktoken/model.py',
        finding: 'tiktoken lists no encoding for these names, GPT-6 among them.',
    },
    {
        maker: 'Google',
        family: 'this Gemini model',
        names: /gemini-/,
        source: 'https://github.com/googleapis/python-genai/blob/a758a472b2173203ebfb2983f292a1f1dbac8d11/google/genai/_local_tokenizer_loader.py',
        finding: 'The SDK\'s local tokenizer supports only the models in GEMINI_TOKENIZERS.',
    },
    {
        maker: 'xAI',
        family: 'Grok 3 and later',
        names: /grok-(?![12](?:$|-))/,
        source: 'https://docs.x.ai/openapi.json',
        finding: 'Only a hosted endpoint, /v1/tokenize-text. No weights or tokenizer after Grok 2 on huggingface.co/xai-org.',
    },
    {
        maker: 'Alibaba',
        family: 'hosted Qwen models',
        names: /qwen[\d.]*-(?:plus|max|turbo|flash(?!-next))/,
        source: 'https://github.com/dashscope/dashscope-sdk-python/blob/main/docs/en/guides/tokenization.md',
        finding: 'The SDK has one local tokenizer for every Qwen name, to "estimate a budget"; exact counts come from the service.',
    },
]);

/**
 * @param {string|null|undefined} model
 * @returns {UnpublishedTokenizer|null}
 */
export function findUnpublishedTokenizer(model) {
    const name = String(model ?? '').toLowerCase();
    return UNPUBLISHED_TOKENIZERS.find(entry => entry.names.test(name)) ?? null;
}
