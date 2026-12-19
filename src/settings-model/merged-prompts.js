import { pagePathsOf } from '../../public/scripts/setting-schemas.js';
import { CONTEXT_CHAT_START, CONTEXT_EXAMPLE_SEPARATOR, SYSPROMPT_CONTENT, SYSPROMPT_ENABLED, SYSPROMPT_POST_HISTORY, USER_PROMPT_BIAS } from '../../public/scripts/settings.js';

// Upstream keeps some prompt texts twice, once for chat completion and once for text completion; here each is one
// setting both read (public/scripts/settings.js, at context/example_separator). These read upstream's
// chat completion copies into them.

/** Upstream's chat completion keys of texts that are settings both modes read, with the setting and upstream's default. */
export const FOLDED_CC_KEYS = Object.freeze({
    new_chat_prompt: { setting: CONTEXT_CHAT_START.name, shipped: '[Start a new Chat]' },
    new_example_chat_prompt: { setting: CONTEXT_EXAMPLE_SEPARATOR.name, shipped: '[Example Chat]' },
    assistant_prefill: { setting: USER_PROMPT_BIAS.name, shipped: '' },
});

/** The chat completion prompts whose texts are the system prompt's, by upstream's identifiers (these read and write its files), with the setting and upstream's default. */
const FOLDED_PROMPTS = Object.freeze({
    main: { setting: SYSPROMPT_CONTENT.name, shipped: 'Write {{char}}\'s next reply in a fictional chat between {{group}} and {{user}}.' },
    jailbreak: { setting: SYSPROMPT_POST_HISTORY.name, shipped: '' },
});

/** The prompt list's names of the markers placing the system prompt's texts. */
const MARKER_NAMES = Object.freeze({ main: 'System Prompt', jailbreak: 'Post-History Instructions' });

/**
 * A chat completion prompt list with its `main` and `jailbreak` prompts made the markers placing the system prompt's
 * texts, and those texts as the settings they are: `texts` has each prompt's text, `changed` only those other than
 * upstream's default.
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
 * An upstream chat completion preset file with its copies of the texts both modes read stated as those settings,
 * where they aren't upstream's defaults: a preset of upstream's defaults would otherwise state them over the
 * templates'. `settings`: the settings it states, by name; `file`: the rest of the file.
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
 * Upstream's settings with its chat completion copies of the texts both modes read moved to those settings when
 * upstream generated with chat completion (`main_api`), else left out: each mode read only its own. Changes
 * `settings`; answers what it couldn't keep.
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
            // Claude's prefill and Start Reply With both started the reply; only Claude was sent the prefill.
            if (value === '' || oai.chat_completion_source !== 'claude') continue;
            const bias = get(setting);
            if (typeof bias === 'string' && bias !== '' && bias !== value) {
                warnings.push(`oai_settings.assistant_prefill (${JSON.stringify(value)}) left out: Start Reply With (${JSON.stringify(bias)}) starts the reply`);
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
            // Upstream's chat completion sent its system prompt whatever text completion's switch said.
            if (Object.keys(folded.texts).length) put(SYSPROMPT_ENABLED.name, true);
        }
    }
    return warnings;
}

/**
 * A chat completion preset file as upstream writes it: `foldedCcFile` undone, from the settings a preset states. A
 * text it doesn't state is left out, which upstream reads as its default; in the prompt list, it is the default.
 * @param {Record<string, unknown>} file the preset's settings of chat completion presets, as their file
 * @param {Record<string, unknown>} overrides every setting the preset states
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

/** Upstream's names of the prompts holding the system prompt's texts. */
const UPSTREAM_NAMES = Object.freeze({ main: 'Main Prompt', jailbreak: 'Post-History Instructions' });
