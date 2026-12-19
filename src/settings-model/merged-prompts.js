import { pagePathsOf } from '../../public/scripts/setting-schemas.js';
import { CONTEXT_CHAT_START, CONTEXT_EXAMPLE_SEPARATOR, SYSPROMPT_CONTENT, SYSPROMPT_ENABLED, SYSPROMPT_POST_HISTORY, USER_PROMPT_BIAS } from '../../public/scripts/settings.js';

// Upstream keeps some prompt texts twice, for chat and text completion; here each is one setting read by both
// (public/scripts/settings.js, near context/example_separator). These functions fold upstream's chat completion
// copies into those settings and back.

/** Upstream chat completion key -> shared setting, with upstream's default (`shipped`). */
export const FOLDED_CC_KEYS = Object.freeze({
    new_chat_prompt: { setting: CONTEXT_CHAT_START.name, shipped: '[Start a new Chat]' },
    new_example_chat_prompt: { setting: CONTEXT_EXAMPLE_SEPARATOR.name, shipped: '[Example Chat]' },
    assistant_prefill: { setting: USER_PROMPT_BIAS.name, shipped: '' },
});

/** Chat completion prompt identifier -> system prompt setting, with upstream's default (`shipped`). */
const FOLDED_PROMPTS = Object.freeze({
    main: { setting: SYSPROMPT_CONTENT.name, shipped: 'Write {{char}}\'s next reply in a fictional chat between {{group}} and {{user}}.' },
    jailbreak: { setting: SYSPROMPT_POST_HISTORY.name, shipped: '' },
});

/** Marker names that replace the `main` and `jailbreak` prompts in the prompt list. */
const MARKER_NAMES = Object.freeze({ main: 'System Prompt', jailbreak: 'Post-History Instructions' });

/**
 * Replaces the `main` and `jailbreak` prompts with markers. `texts`: their text by setting; `changed`: only those
 * differing from upstream's default.
 * @param {unknown} prompts
 * @returns {{ prompts: unknown, texts: Record<string, string>, changed: Record<string, string> }}
 */
export function foldedPrompts(prompts) {
    /** @type {Record<string, string>} */
    const texts = {};
    /** @type {Record<string, string>} */
    const changed = {};
    if (!Array.isArray(prompts)) return { prompts, texts, changed };
    const out = prompts.map(prompt => {
        const id = prompt?.identifier;
        if (!Object.hasOwn(FOLDED_PROMPTS, id) || prompt.marker === true) return prompt;
        const { setting, shipped } = FOLDED_PROMPTS[/** @type {'main' | 'jailbreak'} */ (id)];
        const text = typeof prompt.content === 'string' ? prompt.content : '';
        texts[setting] = text;
        if (text !== shipped) changed[setting] = text;
        const rest = { ...prompt };
        delete rest.content;
        return { ...rest, name: MARKER_NAMES[/** @type {'main' | 'jailbreak'} */ (id)], marker: true };
    });
    return { prompts: out, texts, changed };
}

/**
 * Splits FOLDED_CC_KEYS and folded prompts out of an upstream chat completion preset file. Only non-default values go
 * to `settings`, so a preset of defaults doesn't override the templates.
 * @param {Record<string, unknown>} file
 * @returns {{ file: Record<string, unknown>, settings: Record<string, unknown> }}
 */
export function foldedCcFile(file) {
    const rest = { ...file };
    /** @type {Record<string, unknown>} */
    const settings = {};
    for (const [key, { setting, shipped }] of Object.entries(FOLDED_CC_KEYS)) {
        if (!Object.hasOwn(rest, key)) continue;
        if (rest[key] !== shipped && typeof rest[key] === 'string') settings[setting] = rest[key];
        delete rest[key];
    }
    if (Object.hasOwn(rest, 'prompts')) {
        const folded = foldedPrompts(rest.prompts);
        rest.prompts = folded.prompts;
        Object.assign(settings, folded.changed);
    }
    return { file: rest, settings };
}

/**
 * Moves FOLDED_CC_KEYS and folded prompts from `oai_settings` into the shared settings if `main_api` is 'openai',
 * else drops them. Mutates `settings`.
 * @param {Record<string, any>} settings upstream's whole settings
 * @returns {string[]} warnings
 */
export function foldUpstreamPrompts(settings) {
    const oai = settings.oai_settings;
    if (!oai || typeof oai !== 'object') return [];
    /** @type {string[]} */
    const warnings = [];
    const chat = settings.main_api === 'openai';
    const put = (/** @type {string} */ setting, /** @type {unknown} */ value) => {
        const keys = pagePathsOf(setting)[0].split('.');
        const last = /** @type {string} */ (keys.pop());
        let into = settings;
        for (const key of keys) into = into[key] && typeof into[key] === 'object' ? into[key] : (into[key] = {});
        into[last] = value;
    };
    const get = (/** @type {string} */ setting) => pagePathsOf(setting)[0].split('.').reduce((v, key) => (v && typeof v === 'object' ? v[key] : undefined), /** @type {any} */ (settings));
    for (const [key, { setting }] of Object.entries(FOLDED_CC_KEYS)) {
        if (!Object.hasOwn(oai, key)) continue;
        const value = oai[key];
        delete oai[key];
        if (!chat || typeof value !== 'string') continue;
        if (key === 'assistant_prefill') {
            // Upstream sent the prefill only to Claude, and Start Reply With also starts the reply.
            if (value === '' || oai.chat_completion_source !== 'claude') continue;
            const bias = get(setting);
            if (typeof bias === 'string' && bias !== '' && bias !== value) {
                warnings.push(`dropped oai_settings.assistant_prefill (${JSON.stringify(value)}): Start Reply With is set (${JSON.stringify(bias)})`);
                continue;
            }
        }
        put(setting, value);
    }
    if (Object.hasOwn(oai, 'prompts')) {
        const folded = foldedPrompts(oai.prompts);
        oai.prompts = folded.prompts;
        if (chat) {
            for (const [setting, text] of Object.entries(folded.texts)) put(setting, text);
            // Upstream's chat completion always sent the system prompt, regardless of text completion's switch.
            if (Object.keys(folded.texts).length) put(SYSPROMPT_ENABLED.name, true);
        }
    }
    return warnings;
}

/**
 * Inverse of `foldedCcFile`. An unstated text is omitted (upstream reads its default), except in the prompt list,
 * where it is written as the default.
 * @param {Record<string, unknown>} file the preset's chat completion settings, in file form
 * @param {Record<string, unknown>} overrides all settings the preset states
 * @returns {Record<string, unknown>}
 */
export function unfoldedCcFile(file, overrides) {
    const out = { ...file };
    for (const [key, { setting }] of Object.entries(FOLDED_CC_KEYS)) if (Object.hasOwn(overrides, setting)) out[key] = overrides[setting];
    if (Array.isArray(out.prompts)) {
        out.prompts = out.prompts.map(prompt => {
            const id = prompt?.identifier;
            if (!Object.hasOwn(FOLDED_PROMPTS, id) || prompt.marker !== true) return prompt;
            const { setting, shipped } = FOLDED_PROMPTS[/** @type {'main' | 'jailbreak'} */ (id)];
            const rest = { ...prompt };
            delete rest.marker;
            return { ...rest, name: UPSTREAM_NAMES[/** @type {'main' | 'jailbreak'} */ (id)], content: Object.hasOwn(overrides, setting) ? overrides[setting] : shipped };
        });
    }
    return out;
}

/** Upstream's display names for the `main` and `jailbreak` prompts. */
const UPSTREAM_NAMES = Object.freeze({ main: 'Main Prompt', jailbreak: 'Post-History Instructions' });
