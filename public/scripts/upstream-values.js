// Converts setting values and built-in prompt identifiers between upstream SillyTavern's encoding and ours.
// Only import paths (`importUpstream`, `sectionStatements`, prompt manager import) use the *FromUpstream direction,
// and only export paths (`sectionFile`, `exportUpstream`, prompt manager export) the *ToUpstream one.

import {
    CHAT_NAMES_BEHAVIOR, CHAT_PROMPTS, CHAT_WI_FORMAT, CHAT_PROMPT_ORDER, CONTEXT_PROMPTS, CONTEXT_PROMPT_ORDER, CONTEXT_STORY_STRING_POSITION,
    CONTEXT_STORY_STRING_ROLE, SEND_ON_ENTER, TAG_IMPORT_SETTING, THEME_AVATAR_STYLE, THEME_CHAT_DISPLAY, THEME_TOASTR_POSITION, TOKENIZER,
    WORLD_INFO_CHARACTER_STRATEGY,
} from './settings.js';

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
    [CONTEXT_STORY_STRING_POSITION.name]: Object.freeze({ in_prompt: 0, in_chat: 1 }),
    [CONTEXT_STORY_STRING_ROLE.name]: Object.freeze({ system: 0, user: 1, assistant: 2 }),
    [THEME_AVATAR_STYLE.name]: Object.freeze({ circle: 0, rectangle: 1, square: 2, rounded: 3 }),
    [THEME_CHAT_DISPLAY.name]: Object.freeze({ flat: 0, bubbles: 1, document: 2 }),
    [THEME_TOASTR_POSITION.name]: Object.freeze({
        top_left: 'toast-top-left', top_center: 'toast-top-center', top_right: 'toast-top-right',
        bottom_left: 'toast-bottom-left', bottom_center: 'toast-bottom-center', bottom_right: 'toast-bottom-right',
    }),
    [SEND_ON_ENTER.name]: Object.freeze({ disabled: -1, auto: 0, enabled: 1 }),
    [TAG_IMPORT_SETTING.name]: Object.freeze({ ask: 1, none: 2, all: 3, existing: 4 }),
});

/** Upstream `character_id` of the global prompt order, the only one its prompt manager reads. */
const UPSTREAM_PROMPT_ORDER_ID = 100001;

/** World info placeholder in `chat/wi_format`: upstream's, then ours. */
const UPSTREAM_WORLD_INFO = '{0}';
const WORLD_INFO_MACRO = '{{worldInfo}}';

/**
 * Built-in prompt identifiers, upstream -> ours. `dialogueExamplesRaw`, `anchorBefore` and `anchorAfter` are not
 * upstream prompts; they are this app's former identifiers for context template markers.
 */
const UPSTREAM_PROMPT_IDS = Object.freeze({
    main: 'system_prompt', nsfw: 'auxiliary_prompt', jailbreak: 'post_history_instructions',
    enhanceDefinitions: 'enhance_definitions', charDescription: 'char_description', charPersonality: 'char_personality',
    personaDescription: 'persona_description', worldInfoBefore: 'world_info_before', worldInfoAfter: 'world_info_after',
    dialogueExamples: 'chat_examples', dialogueExamplesRaw: 'chat_examples_raw', chatHistory: 'chat_history',
    anchorBefore: 'extension_prompts_before', anchorAfter: 'extension_prompts_after',
});

/** @type {Readonly<Record<string, string>>} */
const OUR_PROMPT_IDS = Object.freeze(Object.fromEntries(Object.entries(UPSTREAM_PROMPT_IDS).map(([upstream, ours]) => [ours, upstream])));

/**
 * Returns a copy of a context template prompt's `when` condition with each `empty` identifier mapped through `ids`.
 * @param {unknown} when
 * @param {Readonly<Record<string, string>>} ids
 * @returns {unknown}
 */
function conditionWith(when, ids) {
    if (!when || typeof when !== 'object') return when;
    const c = /** @type {Record<string, unknown>} */ (when);
    if (typeof c.empty === 'string') return { ...c, empty: ids[c.empty] ?? c.empty };
    if (c.not !== undefined) return { ...c, not: conditionWith(c.not, ids) };
    for (const key of ['all', 'any']) if (Array.isArray(c[key])) return { ...c, [key]: c[key].map(inner => conditionWith(inner, ids)) };
    return when;
}

/**
 * Maps `identifier` and `when` of each prompt or prompt order entry through `ids`.
 * @param {unknown} list
 * @param {Readonly<Record<string, string>>} ids
 * @returns {unknown}
 */
function withPromptIds(list, ids) {
    if (!Array.isArray(list)) return list;
    return list.map(entry => {
        if (!entry || typeof entry !== 'object') return entry;
        const out = { ...entry };
        if (typeof out.identifier === 'string' && Object.hasOwn(ids, out.identifier)) out.identifier = ids[out.identifier];
        if (out.when !== undefined) out.when = conditionWith(out.when, ids);
        return out;
    });
}

/** Maps upstream built-in identifiers to ours; identifiers already ours pass through. @param {unknown} list */
export const promptsFromUpstream = list => withPromptIds(list, UPSTREAM_PROMPT_IDS);

/** Maps our built-in identifiers to upstream's. @param {unknown} list */
export const promptsToUpstream = list => withPromptIds(list, OUR_PROMPT_IDS);

/** `injection_position`: our name -> upstream code. `relative` places the prompt in order, `absolute` at a chat depth. */
const UPSTREAM_INJECTION_POSITIONS = Object.freeze({ relative: 0, absolute: 1 });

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
 * @param {unknown} order upstream form: `{ character_id, order }[]`, global at `UPSTREAM_PROMPT_ORDER_ID`
 * @returns {unknown} the global entry's `order`; input already in our form passes through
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
 * A setting value of a coded choice (UPSTREAM_CODES) by its name: upstream's code becomes ours. Other settings' values
 * pass through.
 * @param {string} name setting name
 * @param {unknown} value
 * @returns {unknown}
 */
export function choiceByName(name, value) {
    return Object.hasOwn(UPSTREAM_CODES, name) ? codeFromUpstream(UPSTREAM_CODES[name], value) : value;
}

/**
 * Converts a setting value from upstream's encoding to ours. Values already ours, or unknown, pass through.
 * @param {string} name setting name
 * @param {unknown} value
 * @returns {unknown}
 */
export function valueFromUpstream(name, value) {
    if (Object.hasOwn(UPSTREAM_CODES, name)) return choiceByName(name, value);
    if (name === CHAT_PROMPT_ORDER.name || name === CONTEXT_PROMPT_ORDER.name) return promptsFromUpstream(orderFromUpstream(value));
    if (name === CHAT_PROMPTS.name) return promptsFromUpstream(withPositions(value, position => codeFromUpstream(UPSTREAM_INJECTION_POSITIONS, position)));
    if (name === CONTEXT_PROMPTS.name) return promptsFromUpstream(value);
    if (name === CHAT_WI_FORMAT.name) return typeof value === 'string' ? value.replaceAll(UPSTREAM_WORLD_INFO, WORLD_INFO_MACRO) : value;
    return value;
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
    if (name === CHAT_PROMPT_ORDER.name || name === CONTEXT_PROMPT_ORDER.name) {
        return Array.isArray(value) ? [{ character_id: UPSTREAM_PROMPT_ORDER_ID, order: promptsToUpstream(structuredClone(value)) }] : value;
    }
    if (name === CHAT_PROMPTS.name) return promptsToUpstream(withPositions(value, position => (typeof position === 'string' && Object.hasOwn(UPSTREAM_INJECTION_POSITIONS, position) ? UPSTREAM_INJECTION_POSITIONS[/** @type {'relative' | 'absolute'} */ (position)] : position)));
    if (name === CONTEXT_PROMPTS.name) return promptsToUpstream(value);
    if (name === CHAT_WI_FORMAT.name) return typeof value === 'string' ? value.replace(/\{\{\s*worldInfo\s*\}\}/gi, UPSTREAM_WORLD_INFO) : value;
    return value;
}

/** Names of the settings `valueFromUpstream` converts. */
export const CONVERTED_SETTINGS = Object.freeze([...Object.keys(UPSTREAM_CODES), CHAT_PROMPT_ORDER.name, CONTEXT_PROMPT_ORDER.name, CHAT_PROMPTS.name, CONTEXT_PROMPTS.name, CHAT_WI_FORMAT.name]);
