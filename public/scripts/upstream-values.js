// Upstream's forms of the setting values the app holds in forms of its own: an import (`importUpstream`, an upstream
// file's `sectionStatements`, the prompt manager's import) reads upstream's into ours, and an export to upstream's files
// (`sectionFile`, `exportUpstream`, the prompt manager's export) writes ours as upstream's. Nothing else reads
// upstream's forms.

import {
    CHAT_NAMES_BEHAVIOR, CHAT_PROMPTS, CHAT_WI_FORMAT, CHAT_PROMPT_ORDER, CONTEXT_PROMPT_ORDER, CONTEXT_STORY_STRING_POSITION,
    CONTEXT_STORY_STRING_ROLE, SEND_ON_ENTER, TAG_IMPORT_SETTING, THEME_AVATAR_STYLE, THEME_TOASTR_POSITION, TOKENIZER,
    WORLD_INFO_CHARACTER_STRATEGY,
} from './settings.js';

/** Upstream's tokenizer ids, by our name of each tokenizer. */
const UPSTREAM_TOKENIZERS = Object.freeze({
    none: 0, gpt2: 1, openai: 2, llama: 3, nerd: 4, nerd2: 5, api_current: 6, mistral: 7, yi: 8,
    api_textgenerationwebui: 9, api_kobold: 10, claude: 11, llama3: 12, gemma: 13, jamba: 14, qwen2: 15, command_r: 16,
    nemo: 17, deepseek: 18, command_a: 19, best_match: 99,
});

/** Each setting held in another form than upstream's: its values, ours to upstream's. */
const UPSTREAM_CODES = Object.freeze({
    [TOKENIZER.name]: UPSTREAM_TOKENIZERS,
    [CHAT_NAMES_BEHAVIOR.name]: Object.freeze({ none: -1, default: 0, completion: 1, content: 2 }),
    [WORLD_INFO_CHARACTER_STRATEGY.name]: Object.freeze({ evenly: 0, character_first: 1, global_first: 2 }),
    [CONTEXT_STORY_STRING_POSITION.name]: Object.freeze({ in_prompt: 0, in_chat: 1 }),
    [CONTEXT_STORY_STRING_ROLE.name]: Object.freeze({ system: 0, user: 1, assistant: 2 }),
    [THEME_AVATAR_STYLE.name]: Object.freeze({ circle: 0, rectangle: 1, square: 2, rounded: 3 }),
    [THEME_TOASTR_POSITION.name]: Object.freeze({
        top_left: 'toast-top-left', top_center: 'toast-top-center', top_right: 'toast-top-right',
        bottom_left: 'toast-bottom-left', bottom_center: 'toast-bottom-center', bottom_right: 'toast-bottom-right',
    }),
    [SEND_ON_ENTER.name]: Object.freeze({ disabled: -1, auto: 0, enabled: 1 }),
    [TAG_IMPORT_SETTING.name]: Object.freeze({ ask: 1, none: 2, all: 3, existing: 4 }),
});

/** Upstream's id of the prompt order its prompt manager reads, the one of its global strategy. */
const UPSTREAM_PROMPT_ORDER_ID = 100001;

/** Upstream's placeholder of the world info entries' text in `chat/wi_format`, and our macro of it. */
const UPSTREAM_WORLD_INFO = '{0}';
const WORLD_INFO_MACRO = '{{worldInfo}}';

/** A prompt's position, upstream's to ours: among the prompts in order, or at a depth in the chat. */
const UPSTREAM_INJECTION_POSITIONS = Object.freeze({ relative: 0, absolute: 1 });

/**
 * Our value of a code upstream gives: a code of ours, or one upstream's doesn't name, is kept. Upstream's page kept
 * some of its numbers as their text.
 * @param {Readonly<Record<string, unknown>>} codes
 * @param {unknown} value
 */
function codeFromUpstream(codes, value) {
    if (typeof value === 'string' && Object.hasOwn(codes, value)) return value;
    const found = Object.entries(codes).find(([, upstream]) => upstream === value || (typeof upstream === 'number' && typeof value === 'string' && value.trim() !== '' && Number(value) === upstream));
    return found ? found[0] : value;
}

/**
 * @param {unknown} order upstream's: one `{ character_id, order }` per character, the global one at 100001
 * @returns {unknown} ours: the global one's order; a list of entries is ours already
 */
function orderFromUpstream(order) {
    if (!Array.isArray(order) || !order.some(entry => entry && typeof entry === 'object' && Object.hasOwn(entry, 'character_id'))) return order;
    const global = order.find(entry => String(entry?.character_id) === String(UPSTREAM_PROMPT_ORDER_ID));
    return Array.isArray(global?.order) ? structuredClone(global.order) : [];
}

/** @param {unknown} prompts @param {(position: unknown) => unknown} position */
const withPositions = (prompts, position) => (Array.isArray(prompts)
    ? prompts.map(prompt => (prompt && typeof prompt === 'object' && Object.hasOwn(prompt, 'injection_position') ? { ...prompt, injection_position: position(prompt.injection_position) } : prompt))
    : prompts);

/**
 * A setting's value in our form, from upstream's; a value in ours already, or one this doesn't know, is kept.
 * @param {string} name the setting's
 * @param {unknown} value
 * @returns {unknown}
 */
export function valueFromUpstream(name, value) {
    if (Object.hasOwn(UPSTREAM_CODES, name)) return codeFromUpstream(UPSTREAM_CODES[name], value);
    if (name === CHAT_PROMPT_ORDER.name || name === CONTEXT_PROMPT_ORDER.name) return orderFromUpstream(value);
    if (name === CHAT_PROMPTS.name) return withPositions(value, position => codeFromUpstream(UPSTREAM_INJECTION_POSITIONS, position));
    if (name === CHAT_WI_FORMAT.name) return typeof value === 'string' ? value.replaceAll(UPSTREAM_WORLD_INFO, WORLD_INFO_MACRO) : value;
    return value;
}

/**
 * A setting's value in upstream's form, from ours.
 * @param {string} name the setting's
 * @param {unknown} value
 * @returns {unknown}
 */
export function valueToUpstream(name, value) {
    if (Object.hasOwn(UPSTREAM_CODES, name)) {
        const codes = /** @type {Record<string, unknown>} */ (UPSTREAM_CODES[name]);
        return typeof value === 'string' && Object.hasOwn(codes, value) ? codes[value] : value;
    }
    if (name === CHAT_PROMPT_ORDER.name || name === CONTEXT_PROMPT_ORDER.name) {
        return Array.isArray(value) ? [{ character_id: UPSTREAM_PROMPT_ORDER_ID, order: structuredClone(value) }] : value;
    }
    if (name === CHAT_PROMPTS.name) return withPositions(value, position => (typeof position === 'string' && Object.hasOwn(UPSTREAM_INJECTION_POSITIONS, position) ? UPSTREAM_INJECTION_POSITIONS[/** @type {'relative' | 'absolute'} */ (position)] : position));
    if (name === CHAT_WI_FORMAT.name) return typeof value === 'string' ? value.replace(/\{\{\s*worldInfo\s*\}\}/gi, UPSTREAM_WORLD_INFO) : value;
    return value;
}

/** The settings whose values an import reads from upstream's forms. */
export const CONVERTED_SETTINGS = Object.freeze([...Object.keys(UPSTREAM_CODES), CHAT_PROMPT_ORDER.name, CONTEXT_PROMPT_ORDER.name, CHAT_PROMPTS.name, CHAT_WI_FORMAT.name]);
