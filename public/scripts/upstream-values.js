// Upstream's forms of the setting values the app holds in forms of its own, the built-in prompts' identifiers among
// them: an import (`importUpstream`, an upstream file's `sectionStatements`, the prompt manager's import) reads
// upstream's into ours, and an export to upstream's files (`sectionFile`, `exportUpstream`, the prompt manager's export)
// writes ours as upstream's. Nothing else reads upstream's forms.

import {
    CHAT_NAMES_BEHAVIOR, CHAT_PROMPTS, CHAT_WI_FORMAT, CHAT_PROMPT_ORDER, CONTEXT_PROMPTS, CONTEXT_PROMPT_ORDER, CONTEXT_STORY_STRING_POSITION,
    CONTEXT_STORY_STRING_ROLE, SEND_ON_ENTER, TAG_IMPORT_SETTING, THEME_AVATAR_STYLE, THEME_CHAT_DISPLAY, THEME_TOASTR_POSITION, TOKENIZER,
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
    [THEME_CHAT_DISPLAY.name]: Object.freeze({ flat: 0, bubbles: 1, document: 2 }),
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

/**
 * The built-in prompts' identifiers, upstream's to ours. The context template's markers that upstream has no prompt of
 * (the extension prompts' and the unformatted examples') were the app's own former ones.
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
 * A condition of a context template's prompt with each `empty` prompt identifier mapped.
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
 * Prompts or a prompt order's entries with their built-in identifiers, and their conditions', mapped.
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

/** Prompts or a prompt order's entries with upstream's built-in identifiers as ours; ours are kept. @param {unknown} list */
export const promptsFromUpstream = list => withPromptIds(list, UPSTREAM_PROMPT_IDS);

/** Prompts or a prompt order's entries with our built-in identifiers as upstream's. @param {unknown} list */
export const promptsToUpstream = list => withPromptIds(list, OUR_PROMPT_IDS);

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
    if (name === CHAT_PROMPT_ORDER.name || name === CONTEXT_PROMPT_ORDER.name) return promptsFromUpstream(orderFromUpstream(value));
    if (name === CHAT_PROMPTS.name) return promptsFromUpstream(withPositions(value, position => codeFromUpstream(UPSTREAM_INJECTION_POSITIONS, position)));
    if (name === CONTEXT_PROMPTS.name) return promptsFromUpstream(value);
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
        return Array.isArray(value) ? [{ character_id: UPSTREAM_PROMPT_ORDER_ID, order: promptsToUpstream(structuredClone(value)) }] : value;
    }
    if (name === CHAT_PROMPTS.name) return promptsToUpstream(withPositions(value, position => (typeof position === 'string' && Object.hasOwn(UPSTREAM_INJECTION_POSITIONS, position) ? UPSTREAM_INJECTION_POSITIONS[/** @type {'relative' | 'absolute'} */ (position)] : position)));
    if (name === CONTEXT_PROMPTS.name) return promptsToUpstream(value);
    if (name === CHAT_WI_FORMAT.name) return typeof value === 'string' ? value.replace(/\{\{\s*worldInfo\s*\}\}/gi, UPSTREAM_WORLD_INFO) : value;
    return value;
}

/** The settings whose values an import reads from upstream's forms. */
export const CONVERTED_SETTINGS = Object.freeze([...Object.keys(UPSTREAM_CODES), CHAT_PROMPT_ORDER.name, CONTEXT_PROMPT_ORDER.name, CHAT_PROMPTS.name, CONTEXT_PROMPTS.name, CHAT_WI_FORMAT.name]);
