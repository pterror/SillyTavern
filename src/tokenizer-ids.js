import { OFFICIAL_TOKENIZER_IDS, OFFICIAL_TOKENIZERS } from '../public/scripts/official-tokenizers.js';

/**
 * Tokenizer ids (lowercased keys), used as the `tokenizer` setting value and in requests and responses. Upstream's
 * numeric ids are mapped only on import/export (public/scripts/upstream-values.js). Keep in sync with
 * public/scripts/tokenizers.js.
 */
export const tokenizers = {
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

export const TOKENIZER_TYPE_KEYS = {
    [tokenizers.GPT2]: 'gpt2',
    [tokenizers.LLAMA]: 'llama',
    [tokenizers.NERD]: 'nerdstash',
    [tokenizers.NERD2]: 'nerdstash_v2',
    [tokenizers.MISTRAL]: 'mistral',
    [tokenizers.YI]: 'yi',
    [tokenizers.CLAUDE]: 'claude',
    [tokenizers.LLAMA3]: 'llama3',
    [tokenizers.GEMMA]: 'gemma',
    [tokenizers.JAMBA]: 'jamba',
    [tokenizers.QWEN2]: 'qwen2',
    [tokenizers.COMMAND_R]: 'command-r',
    [tokenizers.COMMAND_A]: 'command-a',
    [tokenizers.NEMO]: 'nemo',
    [tokenizers.DEEPSEEK]: 'deepseek',
    ...Object.fromEntries(OFFICIAL_TOKENIZERS.map(({ id, value }) => [value, id])),
};

/**
 * `value` if it is a known tokenizer id, else undefined.
 * @param {unknown} value
 * @returns {string | undefined}
 */
export function tokenizerOf(value) {
    return Object.values(tokenizers).find(id => id === value);
}
