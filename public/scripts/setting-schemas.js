import { settingsToUpdate } from './chat-completion-defaults.js';
import { CC_PREFERENCE_KEYS, CONNECTION_IDS, connectionDefaults, connectionIdOf } from './connection-settings.js';
import { CONTEXT_PROMPT_KEYS, contextControls, instructControls } from './formatting-template-fields.js';
import { CONTEXT_TEMPLATE_POWER_USER_KEYS, PRESET_EXCLUDED_KEYS, TEXT_PRESET_LENGTH_KEYS } from './preset-file-keys.js';
import { DEFAULT_REASONING_SETTINGS } from './reasoning-defaults.js';
import { textgen_types } from './textgen-connection-defaults.js';
import { setting_names } from './textgen-setting-names.js';
import { THEME_FIELDS } from './theme-fields.js';

// Every setting the app knows, by the name the cascade reads it under, with its metadata (docs/design/settings.md,
// Schemas). Shared: the server reads settings with it, and the page can show the settings a predicate matches.
//
// An entry's name is a setting's name or a pattern: `{param}` stands for one or more characters other than `/`,
// `{param...}` for one or more of any. A parameter listed in `params` matches only the values listed. A metadata value
// that is exactly `{param}` (alone, or as an item of a list) is the value the parameter matched; no other value is
// filled, so a default holding braces stays as it is. A name several entries match takes the one with the most
// characters outside parameters (a name without parameters has them all), and of those the first listed.
//
// The metadata keys besides the cascade's own (`default`, `combine`, `order`, `editsAt`, `reads`):
// - `sections`: the upstream preset kinds whose files hold the setting (`preset.openai`, `template.instruct`, `theme`...);
// - `family`: the API family a preset's setting is for: `cc`, `textgen`, `novel` or `kobold`; `worldInfo` for lorebooks;
// - `connection`: which part of the connection: `api`, `chat`, `text`, `kobold`, `novel`, `horde`, `proxy`, `extras`
//   or `secret`; `source` the chat completion source or text completion backend it is one of;
// - `view: true`: how the page is shown (which tab, drawer or panel is open, a list's filters);
// - `regex`: the scope of the regex scripts a setting lists: `global`, `scoped` or `preset`.

/**
 * @typedef {object} SchemaEntry
 * @property {string} name a setting's name, or a pattern of names
 * @property {Readonly<Record<string, readonly string[]>>} [params] the values a parameter may match
 * @property {Readonly<Record<string, unknown>>} meta
 */

/** The settings of how the page is shown, as a predicate (`view` below). */
export const VIEW_SETTINGS = Object.freeze({ key: 'view', equals: true });

/** The keys of the page's `power_user` that are settings of their own, `power_user.<key>`. */
const POWER_USER_KEYS = Object.freeze([
    'allow_name1_display', 'allow_name2_display', 'always_allow_custom_css', 'auto_connect', 'auto_continue',
    'auto_fix_generated_markdown', 'auto_save_msg_edits', 'auto_swipe', 'auto_swipe_blacklist', 'auto_swipe_blacklist_threshold',
    'auto_swipe_minimum_length', 'aux_field', 'charGalleryFullscreen', 'charGalleryGrid', 'charInfoFullscreen', 'charListGrid',
    'chat_truncation', 'collapse_newlines', 'confirm_message_delete', 'console_log_prompts', 'continue_on_send',
    'custom_stopping_strings', 'custom_stopping_strings_macro', 'editor_toolbar', 'enable_md_hotkeys', 'encode_tags',
    'experimental_macro_engine', 'external_media_allowed_overrides', 'external_media_forbidden_overrides', 'fastui_bg_color',
    'forbid_external_media', 'forbid_linked_lorebooks', 'fuzzy_search', 'image_overswipe', 'keybindings', 'lazy_load',
    'macro_text_color', 'markdown_escape_strings', 'max_context_unlocked', 'media_autoplay', 'media_volume',
    'message_token_count_enabled', 'never_resize_avatars', 'pin_examples', 'play_message_sound', 'play_sound_unfocused',
    'prefer_character_jailbreak', 'prefer_character_prompt', 'preset_order', 'removeXML', 'request_token_probabilities',
    'sampler_select', 'send_on_enter', 'show_tag_filters', 'smooth_streaming', 'smooth_streaming_no_think',
    'smooth_streaming_speed', 'sort_field', 'sort_order', 'sort_rule', 'stream_fade_in', 'streaming_fps', 'strip_examples',
    'tab_icons_only', 'tag_import_setting', 'tag_sort_mode', 'token_padding', 'tokenizer', 'trim_spaces', 'user_prompt_bias',
]);

/** The keys of the page's NovelAI settings (`nai_settings`). */
const NOVEL_KEYS = Object.freeze([
    'temperature', 'repetition_penalty', 'repetition_penalty_range', 'repetition_penalty_slope', 'repetition_penalty_frequency',
    'repetition_penalty_presence', 'tail_free_sampling', 'top_k', 'top_p', 'top_a', 'typical_p', 'min_p', 'math1_temp',
    'math1_quad', 'math1_quad_entropy_scale', 'min_length', 'mirostat_lr', 'mirostat_tau', 'phrase_rep_pen', 'streaming_novel',
    'preamble', 'prefix', 'banned_tokens', 'order', 'logit_bias', 'extensions',
]);

/** The keys of the page's KoboldAI settings (`kai_settings`). */
const KOBOLD_KEYS = Object.freeze([
    'temp', 'rep_pen', 'rep_pen_range', 'top_p', 'min_p', 'top_a', 'top_k', 'typical', 'tfs', 'rep_pen_slope', 'streaming_kobold',
    'sampler_order', 'mirostat', 'mirostat_tau', 'mirostat_eta', 'use_default_badwordsids', 'grammar', 'seed', 'extensions',
]);

/** The keys of the page's Horde settings, each `connection/horde/<key>`. */
const HORDE_KEYS = Object.freeze(['models', 'auto_adjust_response_length', 'auto_adjust_context_length', 'trusted_workers_only']);

/** The keys of the page's lorebook settings (`world_info_settings`). */
const WORLD_INFO_KEYS = Object.freeze([
    'world_info', 'world_info_budget', 'world_info_budget_cap', 'world_info_case_sensitive', 'world_info_character_strategy',
    'world_info_depth', 'world_info_include_names', 'world_info_match_whole_words', 'world_info_max_recursion_steps',
    'world_info_min_activations', 'world_info_min_activations_depth_max', 'world_info_overflow_alert', 'world_info_recursive',
    'world_info_use_group_scoring',
]);

/** The keys of the page's background settings; `name` is the background shown. */
const BACKGROUND_KEYS = Object.freeze(['name', 'animated', 'color', 'file', 'folders', 'thumbnail', 'title']);

/** The settings at the top of the page's settings; the API in use is `connection/api`. */
const TOP_KEYS = Object.freeze(['firstRun', 'currentVersion', 'active_character', 'active_group', 'persona']);

/** The keys of the page's `oai_settings` that are no chat completion preset's or connection's. */
const CHAT_PAGE_KEYS = Object.freeze(['api_url_scale']);

/** The keys of a template's file, by template; upstream's page holds them at `power_user.<template>.<key>`. Every file may hold
 * `extensions`, which extensions keep their data in. */
const TEMPLATE_KEYS = Object.freeze({
    instruct: Object.freeze([...instructControls.map(control => control.property), 'extensions']),
    context: Object.freeze([...new Set([...contextControls.map(control => control.property), ...CONTEXT_PROMPT_KEYS, ...CONTEXT_TEMPLATE_POWER_USER_KEYS, 'extensions'])]),
    sysprompt: Object.freeze(['enabled', 'content', 'post_history', 'extensions']),
    reasoning: Object.freeze([...Object.keys(DEFAULT_REASONING_SETTINGS).filter(key => key !== 'name'), 'extensions']),
});

const TEXT_PRESETS = Object.freeze(['preset.textgenerationwebui', 'preset.novel', 'preset.kobold']);

/** The values the page's settings give when nothing states one, which the page reads through the cascade. */
const PAGE_DEFAULTS = Object.freeze({
    'power_user.play_message_sound': false,
    'power_user.play_sound_unfocused': true,
    'power_user.media_volume': 50,
    'power_user.media_autoplay': false,
    'power_user.forbid_external_media': true,
    'power_user.external_media_allowed_overrides': Object.freeze([]),
    'power_user.external_media_forbidden_overrides': Object.freeze([]),
    'power_user.stream_fade_in': false,
    'power_user.aux_field': 'character_version',
    'power_user.streaming_fps': 30,
    'power_user.smooth_streaming': false,
    'power_user.smooth_streaming_no_think': false,
    'power_user.smooth_streaming_speed': 50,
    'power_user.send_on_enter': 0,
    'power_user.continue_on_send': false,
    'power_user.auto_save_msg_edits': false,
    'power_user.confirm_message_delete': true,
    'power_user.always_allow_custom_css': false,
    'power_user.image_overswipe': 'generate',
    'power_user.enable_md_hotkeys': false,
    'power_user.editor_toolbar': Object.freeze([]),
    'power_user.auto_swipe': false,
    'power_user.auto_swipe_minimum_length': 0,
    'power_user.auto_swipe_blacklist': Object.freeze([]),
    'power_user.auto_swipe_blacklist_threshold': 2,
});

const notExcluded = (/** @type {string} */ key) => !PRESET_EXCLUDED_KEYS.includes(key);

/**
 * A container of the page's settings: each key not excluded from its presets is the preset's setting, the rest are
 * the page's, but for the connection's.
 * @param {string} object the page's container
 * @param {readonly string[]} keys
 * @param {string} section
 * @param {string} family
 * @returns {SchemaEntry[]}
 */
function presetContainer(object, keys, section, family) {
    const own = keys.filter(key => connectionIdOf(`${object}.${key}`) === undefined);
    return [
        { name: `${section}/{key}`, params: { key: Object.freeze(own.filter(notExcluded)) }, meta: { sections: [section], family } },
        { name: `${object}.{key}`, params: { key: Object.freeze(own.filter(key => !notExcluded(key))) }, meta: { family } },
    ];
}

/** The chat completion preset keys that are settings of the preset's section, and those that are connection settings. */
const ccPresetKeys = Object.entries(settingsToUpdate).filter(([, [, , , isConnection]]) => !isConnection).map(([presetKey]) => presetKey);
const ccConnection = new Set(Object.entries(settingsToUpdate).filter(([, [, , , isConnection]]) => isConnection).map(([, [, settingKey]]) => connectionIdOf(`oai_settings.${settingKey}`) ?? `oai_settings.${settingKey}`));

/**
 * @param {string} id a connection setting's name
 * @returns {Record<string, unknown>}
 */
function connectionMeta(id) {
    const [, part, source, field] = id.split('/');
    return { connection: part, ...(field === undefined ? {} : { source }) };
}

const connectionDefaultsById = new Map(connectionDefaults().map(([path, value]) => [connectionIdOf(path) ?? path, value]));

/** @type {readonly SchemaEntry[]} */
const ENTRIES = Object.freeze([
    { name: 'view/{key...}', meta: { view: true, editsAt: 'first' } },
    ...CONNECTION_IDS.map(id => ({
        name: id,
        meta: {
            ...connectionMeta(id),
            ...(ccConnection.has(id) ? { sections: ['preset.openai'] } : {}),
            ...(connectionDefaultsById.has(id) ? { default: connectionDefaultsById.get(id) } : {}),
        },
    })),
    { name: 'connection/text/{type}/url', params: { type: Object.freeze(Object.values(textgen_types)) }, meta: { connection: 'text', source: '{type}' } },
    { name: 'connection/horde/{key}', params: { key: HORDE_KEYS }, meta: { connection: 'horde' } },
    { name: 'oai_settings.{key}', params: { key: CC_PREFERENCE_KEYS }, meta: { sections: ['preset.openai'], family: 'cc' } },
    { name: 'oai_settings.{key}', params: { key: CHAT_PAGE_KEYS }, meta: { family: 'cc' } },
    { name: 'preset.openai/{key}', params: { key: Object.freeze(ccPresetKeys) }, meta: { sections: ['preset.openai'], family: 'cc' } },
    ...presetContainer('textgenerationwebui_settings', setting_names, 'preset.textgenerationwebui', 'textgen'),
    ...presetContainer('nai_settings', NOVEL_KEYS, 'preset.novel', 'novel'),
    ...presetContainer('kai_settings', KOBOLD_KEYS, 'preset.kobold', 'kobold'),
    // Holds 'gui' when the KoboldAI page's own values are used rather than a preset's; a preset's name is a selection.
    { name: 'kai_settings.preset_settings', meta: { family: 'kobold' } },
    ...Object.values(TEXT_PRESET_LENGTH_KEYS).map(name => ({ name, meta: { sections: TEXT_PRESETS } })),
    ...Object.entries(TEMPLATE_KEYS).flatMap(([template, keys]) => [
        { name: `template.${template}/{key}`, params: { key: Object.freeze(keys.filter(notExcluded)) }, meta: { sections: [`template.${template}`] } },
        { name: `power_user.${template}.{key}`, params: { key: Object.freeze(keys.filter(key => !notExcluded(key))) }, meta: {} },
    ]),
    { name: 'theme/{key}', params: { key: THEME_FIELDS }, meta: { sections: ['theme'] } },
    { name: 'regex/{scope}', params: { scope: Object.freeze(['global', 'scoped', 'preset']) }, meta: { regex: '{scope}' } },
    { name: 'power_user.{key}', params: { key: POWER_USER_KEYS }, meta: {} },
    ...Object.entries(PAGE_DEFAULTS).map(([name, value]) => ({ name, meta: { default: value } })),
    // A statement may give only some of its fields.
    { name: 'power_user.auto_continue', meta: { combine: 'merge', default: Object.freeze({ enabled: false, allow_chat_completions: false, target_length: 400 }) } },
    { name: 'world_info_settings.{key}', params: { key: WORLD_INFO_KEYS }, meta: { family: 'worldInfo' } },
    { name: 'background.{key}', params: { key: BACKGROUND_KEYS }, meta: {} },
    { name: '{key}', params: { key: TOP_KEYS }, meta: {} },
]);

/**
 * @typedef {object} Compiled
 * @property {RegExp} pattern
 * @property {string[]} names the parameters, in the order the pattern captures them
 * @property {number} literal the characters outside parameters
 * @property {SchemaEntry} entry
 */

/**
 * @param {string} text
 */
const escaped = text => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * @param {SchemaEntry} entry
 * @returns {Compiled}
 */
function compiled(entry) {
    /** @type {string[]} */
    const names = [];
    let source = '';
    let literal = 0;
    let at = 0;
    for (const found of entry.name.matchAll(/\{([A-Za-z_]+)(\.\.\.)?\}/g)) {
        const text = entry.name.slice(at, found.index);
        source += escaped(text);
        literal += text.length;
        names.push(found[1]);
        source += found[2] ? '(.+)' : '([^/]+)';
        at = found.index + found[0].length;
    }
    const rest = entry.name.slice(at);
    return { pattern: new RegExp(`^${source}${escaped(rest)}$`), names, literal: literal + rest.length, entry };
}

// Most characters outside parameters first; a sort is stable, so of those the first listed stays first.
const COMPILED = ENTRIES.map(compiled).sort((a, b) => b.literal - a.literal);

/**
 * @param {unknown} value
 * @param {Record<string, string>} matched
 * @returns {unknown}
 */
function filled(value, matched) {
    if (typeof value === 'string') {
        const param = /^\{([A-Za-z_]+)\}$/.exec(value)?.[1];
        return param !== undefined && Object.hasOwn(matched, param) ? matched[param] : value;
    }
    if (Array.isArray(value)) return Object.freeze(value.map(item => (typeof item === 'string' ? filled(item, matched) : item)));
    return value;
}

/** @type {Map<string, Readonly<Record<string, unknown>> | undefined>} */
const memo = new Map();

/**
 * A setting's shipped metadata, or undefined for a name that is no setting.
 * @param {string} name
 * @returns {import('../../src/settings-cascade.js').Schema | undefined}
 */
export function schemaOf(name) {
    if (memo.has(name)) return memo.get(name);
    /** @type {Readonly<Record<string, unknown>> | undefined} */
    let found;
    for (const { pattern, names, entry } of COMPILED) {
        const match = pattern.exec(name);
        if (!match) continue;
        const matched = Object.fromEntries(names.map((param, i) => [param, match[i + 1]]));
        if (names.some(param => entry.params?.[param] && !entry.params[param].includes(matched[param]))) continue;
        found = Object.freeze(Object.fromEntries(Object.entries(entry.meta).map(([key, value]) => [key, key === 'default' ? value : filled(value, matched)])));
        break;
    }
    memo.set(name, found);
    return found;
}
