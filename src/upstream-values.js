// Converts setting values between upstream SillyTavern's encoding and ours. Only import paths (`importUpstream`,
// `sectionStatements`) use the *FromUpstream direction, and only export paths (`sectionFile`, `exportUpstream`) the
// *ToUpstream one. Upstream's prompt lists are converted in src/settings-model/upstream-layout.js.

import {
    CHAT_NAMES_BEHAVIOR, SEND_ON_ENTER, THEME_AVATAR_STYLE, THEME_CHAT_DISPLAY, THEME_TOASTR_POSITION, TOKENIZER,
    WORLD_INFO_CHARACTER_STRATEGY,
} from './settings-model/settings.js';

/** Our tokenizer name -> upstream numeric tokenizer id. */
const UPSTREAM_TOKENIZERS = Object.freeze({
    none: 0, gpt2: 1, openai: 2, llama: 3, nerd: 4, nerd2: 5, api_current: 6, mistral: 7, yi: 8,
    api_textgenerationwebui: 9, api_kobold: 10, claude: 11, llama3: 12, gemma: 13, jamba: 14, qwen2: 15, command_r: 16,
    nemo: 17, deepseek: 18, command_a: 19, best_match: 99,
});

/** Setting name -> (our value -> upstream value), for settings encoded differently from upstream. */
const UPSTREAM_CODES = Object.freeze({
    [TOKENIZER.name]: UPSTREAM_TOKENIZERS,
    [CHAT_NAMES_BEHAVIOR.name]: Object.freeze({ none: -1, default: 0, completion: 1, content: 2 }),
    [WORLD_INFO_CHARACTER_STRATEGY.name]: Object.freeze({ evenly: 0, character_first: 1, global_first: 2 }),
    [THEME_AVATAR_STYLE.name]: Object.freeze({ circle: 0, rectangle: 1, square: 2, rounded: 3 }),
    [THEME_CHAT_DISPLAY.name]: Object.freeze({ flat: 0, bubbles: 1, document: 2 }),
    [THEME_TOASTR_POSITION.name]: Object.freeze({
        top_left: 'toast-top-left', top_center: 'toast-top-center', top_right: 'toast-top-right',
        bottom_left: 'toast-bottom-left', bottom_center: 'toast-bottom-center', bottom_right: 'toast-bottom-right',
    }),
    [SEND_ON_ENTER.name]: Object.freeze({ disabled: -1, auto: 0, enabled: 1 }),
});

/**
 * Maps an upstream code to our value; values already ours, or unknown, pass through. Numeric strings match numeric
 * codes because upstream stored some numbers as strings.
 * @param {Readonly<Record<string, unknown>>} codes
 * @param {unknown} value
 */
function codeFromUpstream(codes, value) {
    if (typeof value === 'string' && Object.hasOwn(codes, value)) return value;
    const found = Object.entries(codes).find(([, upstream]) => upstream === value || (typeof upstream === 'number' && typeof value === 'string' && value.trim() !== '' && Number(value) === upstream));
    return found ? found[0] : value;
}

/**
 * Converts a setting value from upstream's encoding to ours. Values already ours, or unknown, pass through.
 * @param {string} name setting name
 * @param {unknown} value
 * @returns {unknown}
 */
export function valueFromUpstream(name, value) {
    return Object.hasOwn(UPSTREAM_CODES, name) ? codeFromUpstream(UPSTREAM_CODES[name], value) : value;
}

/**
 * Converts a setting value from our encoding to upstream's.
 * @param {string} name setting name
 * @param {unknown} value
 * @returns {unknown}
 */
export function valueToUpstream(name, value) {
    if (Object.hasOwn(UPSTREAM_CODES, name)) {
        const codes = /** @type {Record<string, unknown>} */ (UPSTREAM_CODES[name]);
        return typeof value === 'string' && Object.hasOwn(codes, value) ? codes[value] : value;
    }
    return value;
}

/** Names of the settings `valueFromUpstream` converts. */
export const CONVERTED_SETTINGS = Object.freeze(Object.keys(UPSTREAM_CODES));
