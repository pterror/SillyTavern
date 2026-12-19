import { TYPE } from '../library-codes.js';
import { DERIVED_SEQUENCES, templateOfFile } from '../instruct-template-format.js';
import { canonicalStringify } from '../../public/scripts/hash-utils.js';
import { settingsToUpdate } from '../../public/scripts/chat-completion-defaults.js';
import { PRESET_EXCLUDED_KEYS, TEXT_PRESET_LENGTH_KEYS } from '../../public/scripts/preset-file-keys.js';
import { THEME_FIELDS } from '../../public/scripts/theme-fields.js';
import { ANY_SETTING, PRESET_LEVEL, changed, orderIdOf, readAlong, resolveField, singleOf, singles, singlesOf } from '../settings-cascade.js';
import { pagePathsOf, schemaOf, settingAtPage, settingNames } from '../../public/scripts/setting-schemas.js';
import { CONVERTED_SETTINGS, valueFromUpstream } from '../../public/scripts/upstream-values.js';
import { biasListFromUpstream, biasListToUpstream } from './sampler-presets.js';
import { BIAS_SUFFIX, holdsSection, presetDraft, presetOf, presetsIn, sectionFile, switchStatement } from './presets.js';
import { contextWithStoryPrompts, unconvertedWarnings } from './story-string.js';
import { DEFAULT_REASONING_SETTINGS } from '../../public/scripts/reasoning-defaults.js';
import { CONNECTION_TYPES, connectionOfPage, connectionPage, hasModes, modeOf, modelPathOf, typeOfPickers } from '../../public/scripts/connection-settings.js';
import { capabilitiesFromUpstream, capabilitiesToUpstream } from './capabilities.js';
import { connectionTypeOfApi, proxiesFromUpstream, proxiesToUpstream, serverHistoryFromUpstream, serverHistoryToUpstream } from './connection-catalogs.js';
import { tokenizerOf } from '../tokenizer-ids.js';
import { personasFromUpstream, personasToUpstream } from './personas.js';
import { regexPresetsFromUpstream, regexScriptsFromUpstream, regexScriptsToUpstream } from './regex.js';
import { dataBankFromUpstream, dataBankToUpstream } from './user-data.js';
import { FOLDED_CC_KEYS, foldUpstreamPrompts, foldedPrompts } from './merged-prompts.js';
import { bookKey } from '../world-info-keys.js';
import { WORLD_INFO_LAST_OPENED } from '../world-info/settings.js';
import { CHAT_LOGIT_BIAS } from '../../public/scripts/settings.js';
import {
    CONNECTION_BYPASS_STATUS_CHECK, CONNECTION_MINIMAX_ENDPOINT, CONNECTION_MODE, CONNECTION_MODEL, CONNECTION_OPENROUTER_ALLOW_FALLBACKS,
    CONNECTION_OPENROUTER_PROVIDERS, CONNECTION_OPENROUTER_QUANTIZATIONS, CONNECTION_POLLINATIONS_ENDPOINT, CONNECTION_PROMPT_POST_PROCESSING,
    CONNECTION_SECRET, CONNECTION_SILICONFLOW_ENDPOINT, CONNECTION_TYPE, CONNECTION_URL, CONNECTION_VERTEXAI_REGION, CONNECTION_ZAI_ENDPOINT,
    REASONING_PREFIX, REASONING_SEPARATOR, REASONING_SUFFIX,
} from '../../public/scripts/settings.js';

const FAMILIES = Object.freeze({
    openai: { object: 'oai_settings' },
    textgenerationwebui: { object: 'textgenerationwebui_settings' },
    novel: { object: 'nai_settings' },
    kobold: { object: 'kai_settings' },
});

const TEMPLATE_KINDS = Object.freeze(['instruct', 'context', 'sysprompt', 'reasoning']);

/**
 * Where upstream's settings name the preset or template of each section it had chosen: read on import as the preset
 * switched on at the user's level. KoboldAI's `gui` is none: it is the setting `kobold/gui_settings`.
 */
const UPSTREAM_SELECTIONS = Object.freeze([
    ['preset.openai', 'oai_settings.preset_settings_openai'],
    ['preset.textgenerationwebui', 'textgenerationwebui_settings.preset'],
    ['preset.novel', 'nai_settings.preset_settings_novel'],
    ['preset.kobold', 'kai_settings.preset_settings'],
    ['template.instruct', 'power_user.instruct.preset'],
    ['template.context', 'power_user.context.preset'],
    ['template.sysprompt', 'power_user.sysprompt.name'],
    ['template.reasoning', 'power_user.reasoning.name'],
    ['theme', 'power_user.theme'],
]);

/** Paths the page held a section's choice at, which are no setting: a save holding one writes nothing of it. */
const FORMER_SELECTIONS = Object.freeze([...UPSTREAM_SELECTIONS.map(([, path]) => path), 'connection_profile', 'oai_settings.bias_preset_selected']);

/**
 * Settings removed whose statements a store converted before keeps until its one-off conversion moves them (the logit
 * bias list chosen, a switch of the list's preset now): a save of the page's settings leaves them as they are.
 */
export const UNCONVERTED_SETTINGS = Object.freeze(['chat/bias_preset_selected']);

/** Paths the page held lists of presets of at, presets now: a save holding one writes nothing of it. */
const FORMER_CATALOGS = Object.freeze(['oai_settings.bias_presets']);

const CC_PRESET_KEYS = Object.freeze(Object.fromEntries(Object.entries(settingsToUpdate)
    .filter(([, [, , , isConnection]]) => !isConnection)
    .map(([presetKey, [, settingKey]]) => [presetKey, settingKey])));

export const APP_DEFAULT = Object.freeze({ $default: true });

/**
 * @param {unknown} value
 */
export function isAppDefault(value) {
    return Boolean(value) && typeof value === 'object' && /** @type {any} */ (value).$default === true && Object.keys(/** @type {object} */ (value)).length === 1;
}

/**
 * The strings a stored custom stop strings value lists: a JSON array of strings, anything else none.
 * @param {unknown} raw
 * @returns {string[]}
 */
export function stopStringsOf(raw) {
    try {
        const strings = typeof raw === 'string' && raw ? JSON.parse(raw) : [];
        return Array.isArray(strings) ? strings.filter(x => typeof x === 'string') : [];
    } catch {
        return [];
    }
}

/** The Extras API's settings, under `extension_settings`. */
const EXTRAS_KEYS = Object.freeze(['apiUrl', 'apiKey', 'autoConnect']);

/** The page's paths of the settings removed: those no code read, the reply cleanup ones, the Extras API's, and the
 * character lists' account settings that became their view settings. */
export const REMOVED_SETTING_PATHS = Object.freeze([
    'power_user.allow_name1_display', 'power_user.allow_name2_display', 'power_user.experimental_macro_engine',
    'power_user.lazy_load', 'power_user.macro_text_color', 'power_user.message_token_count_enabled',
    'power_user.never_resize_avatars', 'power_user.trim_sentences', 'power_user.auto_fix_generated_markdown',
    'power_user.console_log_prompts', 'power_user.removeXML', 'power_user.smooth_streaming',
    'power_user.smooth_streaming_no_think', 'power_user.smooth_streaming_speed', 'power_user.image_overswipe',
    'power_user.instruct.extensions', 'power_user.context.extensions', 'power_user.sysprompt.extensions',
    'power_user.reasoning.extensions', 'oai_settings.extensions', 'textgenerationwebui_settings.extensions',
    'kai_settings.extensions', 'nai_settings.extensions', 'oai_settings.api_url_scale', 'currentVersion',
    'background.animated', 'background.color', 'background.file', 'background.folders', 'background.thumbnail',
    'background.title', 'power_user.collapse_newlines', 'power_user.trim_spaces',
    'power_user.sort_field', 'power_user.sort_order', 'power_user.sort_rule', 'power_user.charGalleryGrid',
    'power_user.show_tag_filters', 'power_user.show_tag_filters_group_candidates',
    'power_user.show_tag_filters_group_members',
    ...EXTRAS_KEYS.map(key => `extension_settings.${key}`),
]);

export const DEAD_PATHS = Object.freeze([
    'selected_button', 'background.thumbnailColumns', 'extension_settings.note.wiAddition', 'extension_settings.quickReply', 'extension_settings.quickReplyV2', 'extension_settings.variables',
    'power_user.auto_sort_tags', 'power_user.charGalleryView', 'power_user.guidance_scale', 'power_user.import_card_tags',
    'power_user.negative_prompt', 'power_user.stscript', 'power_user.world_import_dialog',
    'power_user.instruct.derived', 'power_user.instruct.separator_sequence', 'power_user.instruct.system_prompt',
    'power_user.reasoning.preset', 'power_user.sysprompt.preset', 'textgenerationwebui_settings.stopping_strings',
    'oai_settings.personality_format', 'oai_settings.scenario_format',
    'power_user.movingUI', 'power_user.movingUIState', 'power_user.movingUIPreset', 'power_user.bogus_folders',
    'power_user.persona_show_notifications', 'power_user.persona_sort_order', 'power_user.persona_allow_multi_connections',
    'power_user.persona_auto_lock', 'power_user.model_templates_mappings', 'extension_settings.connectionManager',
    'power_user.instruct_derived', 'power_user.context_derived', 'power_user.instruct.activation_regex',
    'power_user.instruct.bind_to_context', 'oai_settings.bind_preset_to_connection', 'power_user.preset_order',
    ...REMOVED_SETTING_PATHS,
]);

export const DERIVED_PATHS = Object.freeze([
    'accountStorage', 'background.url', 'power_user.chat_template_hash',
    'power_user.persona_description', 'power_user.persona_description_depth',
    'power_user.persona_description_lorebook', 'power_user.persona_description_position', 'power_user.persona_description_role',
    'world_info_settings.charLore', 'world_info_settings.world_info.charLore',
]);

const ELSEWHERE = Object.freeze(['tags', 'tag_map']);

/**
 * @typedef {import('./entity-draft.js').EntityDraft} EntityDraft
 * @typedef {import('../settings-cascade.js').Statement} Statement
 * @typedef {object} UserModel
 * @property {{ level: 'user', statements: Statement[] }} user
 * @property {EntityDraft[]} entities
 * @property {Record<string, unknown>} ext
 * @property {Record<string, unknown>} unknown
 * @property {Record<string, unknown>} elsewhere
 * @property {Record<string, any>} statements
 * @property {string[]} warnings
 * @property {string[]} [kept]
 * @property {boolean} [choicesByName]
 */

/**
 * @param {Record<string, any>} object
 * @param {string} path
 */
function at(object, path) {
    return path.split('.').reduce((value, key) => (value && typeof value === 'object' ? value[key] : undefined), object);
}

/**
 * @param {Record<string, any>} object
 * @param {string} path
 * @param {unknown} value
 */
function put(object, path, value) {
    const keys = path.split('.');
    let target = object;
    for (const key of keys.slice(0, -1)) {
        if (!target[key] || typeof target[key] !== 'object') target[key] = {};
        target = target[key];
    }
    target[keys[keys.length - 1]] = value;
}

/**
 * @param {Record<string, any>} object
 * @param {string} path
 */
function drop(object, path) {
    const keys = path.split('.');
    const parent = at(object, keys.slice(0, -1).join('.')) ?? (keys.length === 1 ? object : undefined);
    if (parent && typeof parent === 'object' && Object.hasOwn(parent, keys[keys.length - 1])) {
        delete parent[keys[keys.length - 1]];
        return true;
    }
    return false;
}

/**
 * @param {unknown} a
 * @param {unknown} b
 */
function same(a, b) {
    return a === b || JSON.stringify(a) === JSON.stringify(b);
}

/**
 * The sections' settings at the page's paths.
 * @param {Record<string, any>} settings
 * @returns {{ fields: [string, string, string][] }}
 */
function bundleLayout(settings) {
    /** @type {[string, string, string][]} */
    const fields = [];
    for (const [family, { object }] of Object.entries(FAMILIES)) {
        const group = `preset.${family}`;
        if (family === 'openai') {
            for (const [presetKey, settingKey] of Object.entries(CC_PRESET_KEYS)) fields.push([group, presetKey, `${object}.${settingKey}`]);
            continue;
        }
        for (const key of Object.keys(settings[object] ?? {})) {
            if (!PRESET_EXCLUDED_KEYS.includes(key)) fields.push([group, key, `${object}.${key}`]);
        }
    }
    for (const kind of TEMPLATE_KINDS) {
        const group = `template.${kind}`;
        for (const key of Object.keys(settings.power_user?.[kind] ?? {})) {
            if (!PRESET_EXCLUDED_KEYS.includes(key) && key !== 'name') fields.push([group, key, `power_user.${kind}.${key}`]);
        }
    }
    for (const key of THEME_FIELDS) fields.push(['theme', key, `power_user.${key}`]);
    return { fields };
}

/** @typedef {import('./presets.js').Presets} Presets */
/** @typedef {import('./presets.js').Skipped} Skipped */

/**
 * @param {Presets} presets
 * @param {EntityDraft[]} drafts presets made since
 * @returns {Presets}
 */
function withDrafts(presets, drafts) {
    const made = presetsIn(drafts);
    return {
        statements: key => made.statements(key) ?? presets.statements(key),
        values: key => made.values(key) ?? presets.values(key),
        named: (section, name) => presets.named(section, name) ?? made.named(section, name),
        has: name => presets.has(name) || made.has(name),
        keys: () => [...new Set([...presets.keys(), ...made.keys()])],
    };
}

/** The shipped instruct template writing the chat as `Name: text` lines, as upstream did with instruct mode off. */
export const PLAIN_TEMPLATE = 'Plain';
/** The secrets store's key of proxy passwords (`SECRET_KEYS.PROXY`). */
const PROXY_SECRET_KEY = 'api_key_proxy';

const PROFILE_SECTIONS = Object.freeze({ instruct: 'template.instruct', context: 'template.context', sysprompt: 'template.sysprompt', 'reasoning-template': 'template.reasoning' });

const PROFILE_FAMILY = Object.freeze({ cc: 'preset.openai', tc: 'preset.textgenerationwebui' });

/**
 * Whether a setting is the connection's, which `connectionOfPage` and `connectionPage` map to and from the page.
 * @param {string} name
 */
const isConnection = name => schemaOf(name)?.connection !== undefined;

/** The secrets keys of the types whose key isn't `api_key_<type>`. */
const SECRET_KEY_OF_TYPE = Object.freeze({ openai_compatible: 'api_key_custom', kobold: 'api_key_koboldcpp', google_ai_studio: 'api_key_makersuite', text_generation_webui: 'api_key_ooba' });

/**
 * The secrets key upstream kept a type's key under.
 * @param {string} type
 * @param {Record<string, any>} settings upstream's, for Vertex AI's auth mode
 */
export function secretKeyOf(type, settings) {
    if (type === 'vertexai' && at(settings, 'oai_settings.vertexai_auth_mode') === 'full') return 'vertexai_service_account_json';
    if (type === 'openai_compatible' && settings.main_api === 'textgenerationwebui') return 'api_key_generic';
    return SECRET_KEY_OF_TYPE[type] ?? `api_key_${type}`;
}

/** The chat completion sources whose server a profile's `api-url` sets, where it isn't `connection/url`: the option it is. */
const CC_URL_OPTIONS = Object.freeze({
    zai: CONNECTION_ZAI_ENDPOINT.name, siliconflow: CONNECTION_SILICONFLOW_ENDPOINT.name, minimax: CONNECTION_MINIMAX_ENDPOINT.name,
    pollinations: CONNECTION_POLLINATIONS_ENDPOINT.name, vertexai: CONNECTION_VERTEXAI_REGION.name,
});

/**
 * The type and mode an upstream `/api` name connects with, and the family of its API.
 * @param {string} api
 * @returns {{ type: string, mode: 'chat' | 'text', family: string } | undefined}
 */
function typeOfApi(api) {
    const found = connectionTypeOfApi(api);
    if (found === undefined) return undefined;
    const at = found.indexOf(':');
    const family = at === -1 ? found : found.slice(0, at);
    const name = at === -1 ? undefined : found.slice(at + 1);
    const mainApi = { openai: 'openai', textgenerationwebui: 'textgenerationwebui', kobold: 'kobold', novel: 'novel', horde: 'koboldhorde' }[family];
    const picked = typeOfPickers(mainApi, family === 'openai' ? name : undefined, family === 'textgenerationwebui' ? name : undefined);
    return picked && { ...picked, family };
}

/**
 * A connection profile's connection and options as the settings they set. Upstream's profile holds what its slash
 * commands read (`api` a /api name, `tokenizer` a tokenizer's lowercased name, `sysprompt-state` 'true' or 'false', `prompt-post-processing` 'none' for none, `proxy` a proxy's name, `secret-id` a stored secret's
 * id, `regex-preset` a regex preset's id).
 * @param {Record<string, any>} profile
 * @param {Record<string, any>[]} proxies upstream's `proxies`
 * @param {(warning: string, field: string) => void} warn `field`: the profile's field left out
 * @returns {{ overrides: Record<string, unknown>, family: string | undefined }} `family`: of the connection's API
 */
function profileSettings(profile, proxies, warn) {
    /** @type {Record<string, unknown>} settings by name, and the page's paths of the rest */
    const overrides = {};
    const picked = typeof profile.api === 'string' ? typeOfApi(profile.api) : undefined;
    if (typeof profile.api === 'string' && picked === undefined) warn(`its API ${JSON.stringify(profile.api)} is none this app knows; left out`, 'api');
    const type = picked?.type;
    const mode = modeOf(type, picked?.mode);
    const known = type === undefined ? undefined : CONNECTION_TYPES[type];
    const family = picked?.family;
    if (type !== undefined) overrides[CONNECTION_TYPE.name] = type;
    if (hasModes(type)) overrides[CONNECTION_MODE.name] = mode;
    const given = (/** @type {string} */ field) => typeof profile[field] === 'string' && (profile[field] !== '' || ['stop-strings', 'start-reply-with'].includes(field));
    if (given('model')) {
        if (modelPathOf(type, mode) !== undefined) overrides[CONNECTION_MODEL.name] = profile.model;
        else warn(`its model ${JSON.stringify(profile.model)} is for no API's model setting; left out`, 'model');
    }
    if (given('api-url')) {
        const source = mode === 'chat' ? known?.chat : undefined;
        if (source !== undefined && Object.hasOwn(CC_URL_OPTIONS, source)) overrides[CC_URL_OPTIONS[source]] = profile['api-url'];
        else if (known && (known.kobold || source === 'custom' || source === 'azure_openai' || mode === 'text')) overrides[CONNECTION_URL.name] = known.kobold ? String(profile['api-url']).replace(/\/+$/, '').replace(/\/api$/, '') : profile['api-url'];
        else warn(`its server URL ${JSON.stringify(profile['api-url'])} is for no API's server setting; left out`, 'api-url');
    }
    if (given('proxy')) {
        const proxy = proxies.find(p => p && p.name === profile.proxy);
        if (proxy) Object.assign(overrides, { [CONNECTION_URL.name]: proxy.url ?? '', ...(proxy.secret_id ? { [CONNECTION_SECRET.name]: proxy.secret_id } : {}) });
        else warn(`its proxy ${JSON.stringify(profile.proxy)} is no saved proxy; left out`, 'proxy');
    }
    // With a proxy, its password is the secret sent.
    if (given('secret-id') && !Object.hasOwn(overrides, CONNECTION_SECRET.name)) overrides[CONNECTION_SECRET.name] = profile['secret-id'];
    if (given('sysprompt-state')) overrides['power_user.sysprompt.enabled'] = profile['sysprompt-state'] === 'true';
    if (given('tokenizer')) {
        if (tokenizerOf(profile.tokenizer) !== undefined) overrides['power_user.tokenizer'] = profile.tokenizer;
        else warn(`its tokenizer ${JSON.stringify(profile.tokenizer)} is none this app knows; left out`, 'tokenizer');
    }
    if (given('stop-strings')) overrides['power_user.custom_stopping_strings'] = profile['stop-strings'];
    if (given('start-reply-with')) overrides['power_user.user_prompt_bias'] = profile['start-reply-with'];
    if (given('prompt-post-processing')) overrides[CONNECTION_PROMPT_POST_PROCESSING.name] = profile['prompt-post-processing'] === 'none' ? '' : profile['prompt-post-processing'];
    return { overrides: Object.fromEntries(Object.entries(overrides).map(([path, value]) => [settingAtPage(path) ?? path, value])), family };
}

/**
 * Stores a secret and gives its id.
 * @callback NewSecret
 * @param {string} key the secret key
 * @param {string} value
 * @param {string} label
 * @returns {string}
 */

/**
 * Upstream's proxy passwords, its saved proxies' and the one in use, as stored secrets (`api_key_proxy`): a saved
 * proxy keeps the id as `secret_id`, and the proxy in use is the connection's chosen secret.
 * @param {Record<string, any>} settings upstream's, changed in place
 * @param {NewSecret | undefined} newSecret
 * @param {string[]} warnings
 */
function proxyPasswordsAsSecrets(settings, newSecret, warnings) {
    /** @type {Map<string, string>} */
    const stored = new Map();
    const secretOf = (/** @type {unknown} */ password, /** @type {string} */ label) => {
        if (typeof password !== 'string' || password === '') return undefined;
        if (!newSecret) {
            warnings.push(`the proxy password of ${JSON.stringify(label)} is left out: no secrets store to keep it in`);
            return undefined;
        }
        if (!stored.has(password)) stored.set(password, newSecret(PROXY_SECRET_KEY, password, label));
        return stored.get(password);
    };
    const asSecret = (/** @type {any} */ proxy) => {
        if (!proxy || typeof proxy !== 'object' || !Object.hasOwn(proxy, 'password')) return;
        const id = secretOf(proxy.password, String(proxy.name || proxy.url || 'proxy'));
        delete proxy.password;
        if (id) proxy.secret_id = id;
    };
    for (const proxy of Array.isArray(settings.proxies) ? settings.proxies : []) asSecret(proxy);
    asSecret(settings.selected_proxy);
    const oai = settings.oai_settings;
    if (oai && typeof oai === 'object' && Object.hasOwn(oai, 'proxy_password')) {
        const id = oai.reverse_proxy ? secretOf(oai.proxy_password, String(oai.reverse_proxy)) : undefined;
        delete oai.proxy_password;
        if (id) oai.secret_id = id;
    }
}

const BOUND_SECTIONS = Object.freeze({ instruct: 'template.instruct', context: 'template.context' });

/**
 * Upstream's connection profiles as presets: each selects the presets it names, and the templates bound to its model
 * for the sections it names none of, and states the connection and options it sets (`profileSettings`). A name a
 * preset has is followed by "(Connection Profile)", and by a number if that is taken too.
 * @param {Record<string, any> | undefined} manager upstream's `extension_settings.connectionManager`
 * @param {Record<string, any> | undefined} bindings upstream's `power_user.model_templates_mappings`
 * @param {Presets} presets
 * @param {(hint: string) => string} newKey
 * @param {Record<string, any>[]} proxies upstream's `proxies`
 * @param {Map<string, string>} regexPresets each upstream regex preset's id: its preset
 * @returns {{ drafts: EntityDraft[], selected: string | undefined, warnings: string[], skipped: Skipped[] }} `selected`: the
 *   key of the profile upstream had selected; `skipped`: what the warnings tell, by the profile's name and field (a
 *   bound model's by the model, field `binding`), and the name a field named where it is no value of the user's
 */
export function profilePresets(manager, bindings, presets, newKey, proxies, regexPresets) {
    /** @type {EntityDraft[]} */
    const drafts = [];
    /** @type {string[]} */
    const warnings = [];
    /** @type {Skipped[]} */
    const skipped = [];
    /** @type {Set<string>} */
    const bound = new Set();
    /** @type {Set<string>} */
    const used = new Set();
    /** @type {string | undefined} */
    let chosen;
    const profiles = Array.isArray(manager?.profiles) ? manager.profiles.filter(p => p && typeof p === 'object') : [];
    for (const [index, profile] of profiles.entries()) {
        const label = `connection profile ${JSON.stringify(profile.name ?? profile.id ?? index + 1)}`;
        /** @type {string[]} */
        const selected = [];
        const of = String(profile.name ?? profile.id ?? index + 1);
        const select = (/** @type {string} */ field, /** @type {string} */ section, /** @type {unknown} */ name) => {
            if (typeof name !== 'string' || name === '') return;
            const key = presets.named(section, name);
            if (key !== undefined) selected.push(key);
            else {
                warnings.push(`${label} names ${JSON.stringify(name)}, which is no preset of its kind; left out`);
                skipped.push({ of, field, ref: name });
            }
        };
        const connection = profileSettings(profile, proxies, (warning, field) => {
            warnings.push(`${label}: ${warning}`);
            skipped.push({ of, field });
        });
        const family = connection.family !== undefined && connection.family !== 'horde' ? `preset.${connection.family}` : PROFILE_FAMILY[profile.mode];
        if (family) select('preset', family, profile.preset);
        // `instruct-state` 'false': instruct mode off, which the Plain template is now.
        for (const [field, section] of Object.entries(PROFILE_SECTIONS)) select(field, section, field === 'instruct' && profile['instruct-state'] === 'false' ? PLAIN_TEMPLATE : profile[field]);
        if (typeof profile['regex-preset'] === 'string' && profile['regex-preset'] !== '') {
            const key = regexPresets.get(profile['regex-preset']);
            if (key !== undefined) selected.push(key);
            else {
                warnings.push(`${label} names the regex preset ${JSON.stringify(profile['regex-preset'])}, which is none upstream had; left out`);
                skipped.push({ of, field: 'regex-preset', ref: profile['regex-preset'] });
            }
        }
        const binding = typeof profile.model === 'string' ? bindings?.[profile.model] : undefined;
        if (binding && typeof binding === 'object') {
            bound.add(profile.model);
            for (const [kind, section] of Object.entries(BOUND_SECTIONS)) {
                if (!selected.some(key => holdsSection(section, presets.values(key) ?? {}))) select(kind, section, binding[kind]);
            }
        }
        const named = typeof profile.name === 'string' && profile.name !== '' ? profile.name : `Connection profile ${index + 1}`;
        const taken = (/** @type {string} */ name) => used.has(name) || presets.has(name);
        const base = taken(named) ? `${named} (Connection Profile)` : named;
        let name = base;
        for (let n = 2; taken(name); n++) name = `${base} ${n}`;
        used.add(name);
        const key = newKey(`preset:profile:${profile.id ?? index}`);
        if (profile.id !== undefined && profile.id === manager?.selectedProfile) chosen = key;
        drafts.push(presetDraft(key, name, [...selected.map(k => switchStatement(k)), ...singles(connection.overrides)]));
    }
    for (const model of Object.keys(bindings ?? {})) {
        if (bound.has(model)) continue;
        warnings.push(`the templates bound to the model ${JSON.stringify(model)} are no connection profile's; left out`);
        skipped.push({ of: model, field: 'binding' });
    }
    return { drafts, selected: chosen, warnings, skipped };
}

/**
 * Upstream's text completion servers, each type's, as presets: each states its type and URL. A name taken is followed by
 * a number.
 * @param {unknown} urls upstream's `server_urls`, by text completion type
 * @param {unknown} backend the text completion type in use
 * @param {Presets} presets
 * @param {(hint: string) => string} newKey
 * @returns {{ drafts: EntityDraft[], selected: string | undefined }} `selected`: the key of the type in use's
 */
function textServerPresets(urls, backend, presets, newKey) {
    /** @type {EntityDraft[]} */
    const drafts = [];
    /** @type {string | undefined} */
    let selected;
    if (!urls || typeof urls !== 'object') return { drafts, selected };
    const taken = (/** @type {string} */ name) => presets.has(name) || drafts.some(d => presetOf(d).name === name);
    for (const [textType, url] of Object.entries(urls)) {
        const picked = typeOfPickers('textgenerationwebui', undefined, textType);
        if (typeof url !== 'string' || url === '' || !picked) continue;
        const base = `${textType} server`;
        let name = base;
        for (let n = 2; taken(name); n++) name = `${base} ${n}`;
        const key = newKey(`preset:server:${textType}`);
        drafts.push(presetDraft(key, name, singles({ [CONNECTION_TYPE.name]: picked.type, ...(hasModes(picked.type) ? { [CONNECTION_MODE.name]: 'text' } : {}), [CONNECTION_URL.name]: url })));
        if (textType === backend) selected = key;
    }
    return { drafts, selected };
}

/**
 * Upstream's settings as this app's model: upstream's older shapes converted, its connection profiles made presets,
 * then read as the app's own settings (`modelOf`). Only upstream's data goes through here.
 * @param {Record<string, any>} upstream
 * @param {{ presets: Presets, newKey: (hint: string) => string, newSecret?: NewSecret, activeSecret?: (key: string) => string | undefined, biasKeys?: Map<string, string> }} options
 *   `presets`: those made from upstream's files, named by the files' names; `biasKeys`: the keys of the logit bias
 *   presets made here, by list (`upstreamBiasKeys`), which the files' presets may switch on; `newSecret`: stores a proxy password,
 *   without which they're left out; `activeSecret`: the id of the secret upstream marked active under a secrets key,
 *   which upstream sent for a connection choosing none
 * @returns {UserModel}
 */
export function importUpstream(upstream, { presets, newKey, newSecret, activeSecret, biasKeys = upstreamBiasKeys(upstream, newKey) }) {
    const settings = structuredClone(upstream);
    /** @type {string[]} */
    const warnings = [];
    /** @type {EntityDraft[]} */
    const entities = [];
    proxyPasswordsAsSecrets(settings, newSecret, warnings);
    // Upstream sent a connection choosing no secret its key's active one: the one chosen here.
    const picked = typeOfPickers(settings.main_api, at(settings, 'oai_settings.chat_completion_source'), at(settings, 'textgenerationwebui_settings.type'));
    const activeId = picked && !at(settings, 'oai_settings.secret_id') ? activeSecret?.(secretKeyOf(picked.type, settings)) : undefined;
    if (activeId) put(settings, 'oai_settings.secret_id', activeId);

    // Upstream's older names of settings upstream's page read once and replaced.
    const powerUser = at(settings, 'power_user');
    if (powerUser && typeof powerUser === 'object') {
        if (powerUser.auto_sort_tags !== undefined && powerUser.tag_sort_mode === undefined) powerUser.tag_sort_mode = powerUser.auto_sort_tags ? 'alphabetical' : 'manual';
        if (powerUser.import_card_tags !== undefined && powerUser.tag_import_setting === undefined) powerUser.tag_import_setting = powerUser.import_card_tags ? 'ask' : 'none';
        for (const key of /** @type {const} */ (['guidance_scale', 'negative_prompt'])) {
            if (!powerUser[key]) continue;
            const global = ((settings.extension_settings ??= {}).cfg ??= {}).global ??= {};
            global[key] = powerUser[key];
        }
        // Upstream kept the context template's one-line generation beside the template's other settings.
        if (powerUser.single_line !== undefined) {
            if (powerUser.context && typeof powerUser.context === 'object') powerUser.context.single_line = powerUser.single_line === true;
            delete powerUser.single_line;
        }
    }

    // It reads the prompts by upstream's identifiers.
    warnings.push(...foldUpstreamPrompts(settings));

    // Upstream's codes and shapes of values, as ours.
    for (const setting of CONVERTED_SETTINGS) {
        for (const path of pagePathsOf(setting)) {
            const value = at(settings, path);
            if (value !== undefined) put(settings, path, valueFromUpstream(setting, value));
        }
    }

    // With instruct mode off upstream wrote the chat as `Name: text` lines, which the Plain template writes; the
    // template's values it held were in no use. Always-add-name, which named the reply there only, is the template's
    // naming of it; with instruct mode on it had no effect.
    const instruct = at(settings, 'power_user.instruct');
    const alwaysName = at(settings, 'power_user.always_force_name2');
    drop(settings, 'power_user.always_force_name2');
    if (!instruct || typeof instruct !== 'object' || instruct.enabled !== true) {
        put(settings, 'power_user.instruct', alwaysName === false ? { preset: PLAIN_TEMPLATE, name_reply: false } : { preset: PLAIN_TEMPLATE });
    } else {
        delete instruct.enabled;
        put(settings, 'power_user.instruct', templateOfFile(instruct));
    }

    const context = at(settings, 'power_user.context');
    if (context && typeof context === 'object') {
        const converted = contextWithStoryPrompts(context);
        settings.power_user.context = converted.context;
        warnings.push(...unconvertedWarnings('power_user.context', converted.unconverted));
    }

    // Older settings stored custom delimiters without choosing a template. Convert them with the settings,
    // before a page opens, rather than manufacturing a file from a browser's startup handler.
    const reasoning = at(settings, 'power_user.reasoning');
    if (reasoning && reasoning.name === undefined) {
        const section = 'template.reasoning';
        const shippedKey = presets.named(section, DEFAULT_REASONING_SETTINGS.name);
        const shipped = shippedKey === undefined ? undefined : sectionFile(section, presets.values(shippedKey) ?? {});
        const values = { ...DEFAULT_REASONING_SETTINGS, ...reasoning };
        if (!shipped) reasoning.name = '';
        else if (['prefix', 'suffix', 'separator'].every(key => values[key] === shipped[key])) {
            reasoning.name = DEFAULT_REASONING_SETTINGS.name;
        } else {
            let name = '[Migrated] Custom';
            let suffix = 1;
            while (presets.has(name)) name = `[Migrated] Custom (${suffix++})`;
            entities.push(presetDraft(newKey(`preset:${section}:${name}`), name, singles({
                [REASONING_PREFIX.name]: values.prefix, [REASONING_SUFFIX.name]: values.suffix, [REASONING_SEPARATOR.name]: values.separator,
            })));
            reasoning.name = name;
        }
    }

    const regex = regexPresetsFromUpstream(at(settings, 'extension_settings.regex_presets'), { newKey, has: withDrafts(presets, entities).has });
    entities.push(...regex.drafts);
    warnings.push(...regex.warnings);
    drop(settings, 'extension_settings.regex_presets');

    const profiles = profilePresets(settings.extension_settings?.connectionManager, at(settings, 'power_user.model_templates_mappings'), withDrafts(presets, entities), newKey, Array.isArray(settings.proxies) ? settings.proxies : [], regex.keyOf);
    entities.push(...profiles.drafts);
    warnings.push(...profiles.warnings);
    const selected = /** @type {string[]} */ ([regex.selected, profiles.selected].filter(key => key !== undefined));
    if (settings.extension_settings) delete settings.extension_settings.connectionManager;
    drop(settings, 'power_user.model_templates_mappings');

    // Upstream's background `animation` played the backgrounds' thumbnails: the setting of that here.
    const animation = at(settings, 'background.animation');
    drop(settings, 'background.animation');
    if (typeof animation === 'boolean' && at(settings, 'background.animatedThumbnails') === undefined) put(settings, 'background.animatedThumbnails', animation);

    // Upstream's older settings kept the KoboldAI choice at the top level: read as the newer.
    if (typeof settings.preset_settings === 'string' && at(settings, 'kai_settings.preset_settings') === undefined) put(settings, 'kai_settings.preset_settings', settings.preset_settings);
    delete settings.preset_settings;
    // Upstream's KoboldAI choice `gui` used KoboldAI's own settings, the setting `kobold/gui_settings` now; any other
    // choice, a preset (switched on below), didn't: stated off, unless the preset gives that.
    const koboldChoice = at(settings, 'kai_settings.preset_settings');
    if (koboldChoice === 'gui') put(settings, 'kai_settings.gui_settings', true);
    else if (typeof koboldChoice === 'string' && koboldChoice !== '') put(settings, 'kai_settings.gui_settings', false);

    // Each preset upstream had chosen is switched on before the profile, so what the user chose since wins, unless what
    // the profile switches on has it already.
    const known = withDrafts(presets, entities);
    const byProfile = new Set(readAlong([{ level: 'user', statements: selected.map(key => switchStatement(key)) }], ANY_SETTING, catalogOf(known.statements)).order.presets);
    /** @type {string[]} */
    const chosen = [];
    for (const [section, path] of UPSTREAM_SELECTIONS) {
        const name = at(settings, path);
        drop(settings, path);
        if (typeof name !== 'string' || name === '' || (section === 'preset.kobold' && name === 'gui')) continue;
        const key = known.named(section, name);
        if (key === undefined) warnings.push(`${path} names ${JSON.stringify(name)}, which is no preset of its kind; dropped`);
        else if (!byProfile.has(key) && !chosen.includes(key)) chosen.unshift(key);
    }

    // Upstream's default persona, else its current one, is the user's statement of `persona`.
    const { inUse } = personasFromUpstream({ default_persona: at(settings, 'power_user.default_persona'), user_avatar: settings.user_avatar });
    drop(settings, 'power_user.default_persona');
    delete settings.user_avatar;
    if (inUse !== undefined && settings.persona === undefined) settings.persona = inUse;

    // The world upstream's editor last showed, by its key.
    const lastOpened = at(settings, 'power_user.wi_last_editor_book');
    drop(settings, 'power_user.wi_last_editor_book');
    const lastOpenedKey = typeof lastOpened === 'string' ? bookKey(lastOpened) : '';

    // Each of upstream's logit bias lists is a preset stating the logit bias; the one upstream had chosen is on.
    const biasLists = at(settings, 'oai_settings.bias_presets');
    const biasChosen = at(settings, 'oai_settings.bias_preset_selected');
    if (biasLists && typeof biasLists === 'object' && !Array.isArray(biasLists)) {
        for (const [name, list] of Object.entries(biasLists)) {
            const bias = biasListFromUpstream(name, /** @type {any} */ (list));
            warnings.push(...bias.warnings);
            let unique = name;
            for (let n = 1; withDrafts(presets, entities).has(unique); n++) unique = n === 1 ? `${name}${BIAS_SUFFIX}` : `${name}${BIAS_SUFFIX} ${n}`;
            const key = biasKeys.get(name) ?? newKey(`preset:logit_bias:${name}`);
            entities.push(presetDraft(key, unique, singles({ [CHAT_LOGIT_BIAS.name]: biasListToUpstream(bias.list) })));
            if (name === biasChosen) chosen.push(key);
        }
    }
    drop(settings, 'oai_settings.bias_presets');

    const servers = textServerPresets(at(settings, 'textgenerationwebui_settings.server_urls'), at(settings, 'textgenerationwebui_settings.type'), withDrafts(presets, entities), newKey);
    entities.push(...servers.drafts);
    if (servers.selected !== undefined) selected.push(servers.selected);

    const model = modelOf(settings, { presets: withDrafts(presets, entities), newKey, statements: [...chosen, ...selected].map(key => switchStatement(key)), keepsUnknown: false });
    const user = lastOpenedKey === '' ? model.user : { ...model.user, statements: changed(model.user.statements, { set: { [WORLD_INFO_LAST_OPENED.name]: lastOpenedKey } }) };
    return { ...model, user, entities: [...entities, ...model.entities], warnings: [...warnings, ...model.warnings] };
}

/**
 * The keys of the logit bias presets upstream's lists become, by list, made before upstream's preset files are read so
 * a chat completion file's choice of a list is a switch of its preset.
 * @param {Record<string, any>} upstream
 * @param {(hint: string) => string} newKey
 * @returns {Map<string, string>}
 */
export function upstreamBiasKeys(upstream, newKey) {
    const lists = at(upstream, 'oai_settings.bias_presets');
    if (!lists || typeof lists !== 'object' || Array.isArray(lists)) return new Map();
    return new Map(Object.keys(lists).map(name => [name, newKey(`preset:logit_bias:${name}`)]));
}

/**
 * The app's own settings, as the page holds them, as its model. Upstream's older shapes aren't read here. A value is
 * the user's statement of it alone when it isn't the one the presets switched on give, nor the setting's default when
 * the user doesn't state it: the page is given every default. The user's statements before (`statements`, which the
 * page doesn't hold) stay where they are, but for those of one setting's value alone: one of a value now another goes
 * first, one of a value the page no longer states goes; one of a view setting the page has no path of stays.
 * @param {Record<string, any>} own
 * @param {{ presets: Presets, newKey: (hint: string) => string, statements?: Statement[], keepsUnknown?: boolean }} options
 *   keepsUnknown: whether a value at a path naming no setting is kept as it came, else dropped (an imported file's)
 * @returns {UserModel}
 */
export function modelOf(own, { presets, newKey, statements: before = [], keepsUnknown = true }) {
    const settings = structuredClone(own);
    /** @type {string[]} */
    const warnings = [];
    /** @type {Record<string, unknown>} the values stated at the user's place, each alone */
    const values = {};
    /** @type {EntityDraft[]} */
    const entities = [];
    /** @type {Record<string, any>} */
    const statements = {};
    /** @type {Record<string, unknown>} the values the page holds at paths naming no setting, by path */
    const unknown = {};
    const keepUnknown = (/** @type {string} */ path, /** @type {unknown} */ value) => {
        if (!keepsUnknown) {
            warnings.push(`${path} isn't a setting this app knows; dropped`);
            return;
        }
        unknown[path] = value;
        warnings.push(`${path} isn't a setting this app knows; kept as it came`);
    };

    for (const path of DEAD_PATHS) {
        if (at(settings, path) !== undefined && drop(settings, path)) warnings.push(`${path} is no longer read; dropped`);
    }
    for (const path of [...DERIVED_PATHS, ...FORMER_SELECTIONS, ...FORMER_CATALOGS]) drop(settings, path);

    const catalog = catalogOf(presets.statements);
    const kept = structuredClone(before);
    // The connection is read whole, its settings at the paths of the type in use (connection-settings.js).
    const connection = connectionOfPage(settings);
    // A setting held at two paths (the secret, OpenRouter's routing) the page changed at one other than the mode in
    // use's: the changed one.
    const statedBefore = singlesOf({ statements: before });
    for (const name of settingNames().filter(isConnection)) {
        const paths = pagePathsOf(name);
        if (paths.length > 1 && schemaOf(name)?.connection !== 'model' && schemaOf(name)?.connection !== 'url' && schemaOf(name)?.connection !== 'type') {
            const was = statedBefore[name] ?? schemaOf(name)?.default;
            const changed = paths.map(path => at(settings, path)).find(value => value !== undefined && !same(value, was));
            if (changed !== undefined && same(connection[name], was)) connection[name] = changed;
        }
        for (const path of paths) drop(settings, path);
    }
    const { fields } = bundleLayout(settings);
    // What the presets and the user's other statements give, which a value of the page's is stated alone against.
    const places = [{ level: 'user', statements: kept.filter(statement => singleOf(statement) === undefined) }];
    const stated = singlesOf({ statements: before });
    /** Whether the user's place gives a value without stating it: a preset switched on gives it, or the default, which the user doesn't state otherwise. */
    const given = (/** @type {string} */ id, /** @type {unknown} */ value) => {
        const resolved = resolveField(places, id, catalog);
        return same(resolved.value, value) && (resolved.level === PRESET_LEVEL || (resolved.from === 'default' && !Object.hasOwn(stated, id)));
    };
    /** @type {Set<string>} */
    const seen = new Set();
    for (const [, , path] of fields) {
        const value = at(settings, path);
        if (value === undefined) continue;
        const id = settingAtPage(path);
        drop(settings, path);
        if (id === undefined) {
            keepUnknown(path, value);
            continue;
        }
        seen.add(id);
        if (!given(id, value)) values[id] = value;
    }
    /** Whether a preset switched on gives a value other than the default, which a page without the setting had. */
    const presetDiffers = (/** @type {string} */ id) => {
        const resolved = resolveField(places, id, catalog);
        const shipped = schemaOf(id)?.default;
        return resolved.level === PRESET_LEVEL && (shipped === undefined || !same(resolved.value, shipped));
    };
    const { order, along } = readAlong(places, ANY_SETTING, catalog);
    for (const place of along.map(index => order.read[index]).filter(place => place.level === PRESET_LEVEL)) {
        for (const id of Object.keys(singlesOf(place))) {
            // A setting a section's files hold under a key of its own, which the page gives no value of: the page had
            // the default, stated only when the presets give another.
            if (schemaOf(id)?.file === undefined || seen.has(id) || !presetDiffers(id)) continue;
            values[id] = APP_DEFAULT;
        }
    }
    for (const setting of Object.values(TEXT_PRESET_LENGTH_KEYS)) {
        if (!Object.hasOwn(settings, setting)) {
            if (presetDiffers(setting)) values[setting] = APP_DEFAULT;
            continue;
        }
        if (!given(setting, settings[setting])) values[setting] = settings[setting];
        delete settings[setting];
    }

    const state = (/** @type {string} */ id, /** @type {unknown} */ value, path = id) => {
        if (schemaOf(id) === undefined) {
            keepUnknown(path, value);
            return;
        }
        if (given(id, value)) return;
        values[id] = value;
    };
    /** A page's path: the setting it holds, else the path, which then holds no setting. */
    const stateAt = (/** @type {string} */ path, /** @type {unknown} */ value) => state(settingAtPage(path) ?? path, value, path);

    const ext = settings.extension_settings ?? {};
    for (const [name, value] of Object.entries(connection)) state(name, value);
    // What the type in use has no path for (a service's fixed address, KoboldAI's model) the page can't change.
    for (const name of [CONNECTION_URL.name, CONNECTION_MODEL.name]) {
        if (!Object.hasOwn(connection, name) && stated[name] !== undefined) values[name] = stated[name];
    }
    drop(settings, 'textgenerationwebui_settings.server_urls');
    for (const key of EXTRAS_KEYS) delete ext[key];
    const fromCapabilities = capabilitiesFromUpstream(ext, entities, newKey);
    entities.push(...fromCapabilities.connections);
    statements.capabilities = fromCapabilities.capabilities;
    statements.sources = fromCapabilities.connections.map(c => c.key);
    Object.assign(ext, fromCapabilities.settings);

    const proxies = proxiesFromUpstream(settings.proxies, settings.selected_proxy);
    entities.push(...proxies.proxies);
    statements.proxy = proxies.selected;
    warnings.push(...proxies.warnings);
    delete settings.proxies;
    delete settings.selected_proxy;

    const servers = serverHistoryFromUpstream(at(settings, SERVER_HISTORY_PATH));
    entities.push(...servers.servers);
    statements.order = { serverHistory: servers.servers.map(e => e.key) };
    warnings.push(...servers.warnings);
    drop(settings, SERVER_HISTORY_PATH);

    const personas = personasFromUpstream({
        personas: at(settings, 'power_user.personas'),
        persona_descriptions: at(settings, 'power_user.persona_descriptions'),
        persona_data: at(settings, 'power_user.persona_data'),
        user_avatar: typeof settings.persona === 'string' ? settings.persona : undefined,
        username: settings.username,
    });
    entities.push(...personas.personas);
    for (const { owner, persona } of personas.connected) {
        const level = ((statements.levels ??= {})[`${owner.type}:${owner.id}`] ??= { statements: [] });
        level.statements = changed(level.statements, { set: { persona } });
    }
    if (personas.username !== undefined) statements.username = personas.username;
    warnings.push(...personas.warnings);
    for (const path of ['power_user.personas', 'power_user.persona_descriptions', 'power_user.persona_data', 'username']) drop(settings, path);

    if (Array.isArray(ext.regex)) {
        const scripts = regexScriptsFromUpstream(ext.regex, { newKey });
        entities.push(...scripts.scripts);
        statements.regexScripts = scripts.scripts.map(s => s.key);
        warnings.push(...scripts.warnings);
        delete ext.regex;
    }
    if (ext.attachments || ext.character_attachments || ext.disabled_attachments) {
        const bank = dataBankFromUpstream(ext);
        entities.push(...bank.files);
        statements.dataBank = { user: bank.user, characters: bank.characters, disabledElsewhere: bank.disabledElsewhere };
        warnings.push(...bank.warnings);
        for (const key of ['attachments', 'character_attachments', 'disabled_attachments']) delete ext[key];
    }

    /** @type {Record<string, unknown>} */
    const extOut = {};
    for (const [key, value] of Object.entries(ext)) extOut[key] = value;
    delete settings.extension_settings;
    /** @type {Record<string, unknown>} */
    const elsewhere = {};
    for (const key of ELSEWHERE) {
        if (Object.hasOwn(settings, key)) {
            elsewhere[key] = settings[key];
            delete settings[key];
        }
    }
    for (const [key, value] of Object.entries(settings)) {
        if (settingAtPage(key) !== undefined) {
            stateAt(key, value);
        } else if (value && typeof value === 'object' && !Array.isArray(value) && PREFERENCE_CONTAINERS.includes(key)) {
            for (const [inner, innerValue] of Object.entries(value)) {
                if (key === 'power_user' && TEMPLATE_KINDS.includes(inner) && innerValue && typeof innerValue === 'object') {
                    for (const [k, v] of Object.entries(innerValue)) stateAt(`power_user.${inner}.${k}`, v);
                    continue;
                }
                stateAt(`${key}.${inner}`, innerValue);
            }
        } else {
            keepUnknown(key, value);
        }
    }
    const had = singlesOf({ statements: kept });
    const user = /** @type {UserModel['user']} */ ({
        level: 'user',
        statements: changed(kept, {
            set: Object.fromEntries(Object.entries(values).filter(([id, value]) => !Object.hasOwn(had, id) || !same(had[id], value))),
            delete: Object.keys(had).filter(id => !Object.hasOwn(values, id) && !(schemaOf(id)?.view === true && pagePathsOf(id).length === 0) && !UNCONVERTED_SETTINGS.includes(id)),
        }),
    });
    return { user, entities, ext: extOut, unknown, elsewhere, statements, warnings };
}

/**
 * @param {UserModel} model
 */
export function userConnections(model) {
    const sources = model.statements.sources ? new Set(model.statements.sources) : null;
    return model.entities.filter(e => e.type === TYPE.connection && (!sources || sources.has(e.key)));
}

/**
 * What the cascade reads settings with: the presets' statements and the settings' schemas.
 * @param {(key: string) => Statement[] | undefined} presets
 * @returns {import('../settings-cascade.js').Catalog}
 */
export function catalogOf(presets) {
    return { schemaOf, preset: presets };
}

/**
 * @param {UserModel} model
 * @param {{ places?: import('../settings-cascade.js').Place[], within?: (place: import('../settings-cascade.js').Place) => boolean, viewing?: string[], koboldCpp?: (url: string) => boolean }} [options]
 *   places: every place but the user's and the presets', at the levels of the cascade; within: the places whose
 *   statements of values are read, all when absent; viewing: the presets read though no place switches them on;
 *   koboldCpp: whether the KoboldAI server at a URL was detected as KoboldCpp, which the page shows as text completion
 * @returns {{ settings: Record<string, any>, warnings: string[], sources: Record<string, string>, connection: Record<string, unknown> }}
 *   connection: the connection settings the page's are made of, by name, as they resolve
 */
export function assemble(model, { places: closer = [], within = () => true, viewing = [], koboldCpp = () => false } = {}) {
    /** @type {string[]} */
    const warnings = [];
    /** @type {Record<string, any>} */
    const settings = {};
    const { user, entities, statements } = model;
    const byType = (/** @type {number} */ type) => entities.filter(e => e.type === type);

    const connections = userConnections(model);
    for (const object of ['oai_settings', 'textgenerationwebui_settings', 'kai_settings', 'nai_settings', 'horde_settings']) settings[object] = {};
    settings.extension_settings = {};

    const { fields } = bundleLayout({});
    const catalog = { ...catalogOf(presetsIn(entities).statements), viewing };
    const stating = [...closer, { level: 'user', statements: user.statements }];
    /** @type {Record<string, string>} */
    const sources = {};
    const sourceOf = (/** @type {import('../settings-cascade.js').Place} */ place) => (place.level === 'character' && place.id?.startsWith('group:') ? 'group' : orderIdOf(place));
    /**
     * @param {string} id
     * @param {string} [path]
     */
    const resolved = (id, path = isConnection(id) ? id : undefined) => {
        const r = resolveField(stating, id, catalog, { within });
        if (path && r.index !== -1 && !isAppDefault(r.value)) sources[path] = sourceOf(r.order.read[r.index]);
        return r.value;
    };
    const layoutPaths = new Map(fields.map(([group, field, path]) => [`${group}/${field}`, path]));
    for (const [id, path] of layoutPaths) {
        const value = resolved(id, path);
        if (value !== undefined && !isAppDefault(value)) put(settings, path, structuredClone(value));
    }
    for (const setting of Object.values(TEXT_PRESET_LENGTH_KEYS)) {
        const value = resolved(setting, setting);
        if (value !== undefined && !isAppDefault(value)) settings[setting] = value;
    }

    const lengths = Object.values(TEXT_PRESET_LENGTH_KEYS);
    // Every setting the page holds, defaults among them: the page keeps none of its own.
    for (const id of settingNames()) {
        if (layoutPaths.has(id) || lengths.includes(id) || isConnection(id)) continue;
        for (const at of pagePathsOf(id)) {
            const value = resolved(id, at);
            if (value !== undefined && !isAppDefault(value)) put(settings, at, structuredClone(value));
        }
    }
    /** @type {Map<string, unknown>} */
    const connection = new Map();
    const connectionValue = (/** @type {string} */ id) => {
        if (!connection.has(id)) connection.set(id, resolved(id));
        return connection.get(id);
    };
    settings.textgenerationwebui_settings.server_urls = {};
    for (const [path, value] of Object.entries(connectionPage(connectionValue, koboldCpp))) {
        if (value === undefined || isAppDefault(value)) continue;
        put(settings, path, structuredClone(value));
        const id = settingAtPage(path);
        if (id !== undefined && sources[id] !== undefined) sources[path] = sources[id];
    }
    for (const id of connection.keys()) delete sources[id];

    const { proxies, selected_proxy } = proxiesToUpstream(byType(TYPE.proxy), statements.proxy);
    settings.proxies = proxies;
    if (selected_proxy) settings.selected_proxy = selected_proxy;
    const ordered = (/** @type {number} */ type, /** @type {string[] | undefined} */ order) => {
        const all = byType(type);
        return order ? [...all].sort((a, b) => order.indexOf(a.key) - order.indexOf(b.key)) : all;
    };
    const servers = ordered(TYPE.serverHistory, statements.order?.serverHistory);
    if (servers.length) put(settings, SERVER_HISTORY_PATH, serverHistoryToUpstream(servers));
    const connected = Object.entries(statements.levels ?? {}).flatMap(([owner, level]) => {
        const persona = singlesOf(level).persona;
        const colon = owner.indexOf(':');
        return typeof persona === 'string' ? [{ owner: { type: /** @type {'character' | 'group'} */ (owner.slice(0, colon)), id: owner.slice(colon + 1) }, persona }] : [];
    });
    const persona = personasToUpstream(byType(TYPE.persona), { inUse: settings.persona, connected, username: statements.username });
    put(settings, 'power_user.persona_data', persona.persona_data);
    put(settings, 'power_user.personas', persona.personas);
    put(settings, 'power_user.persona_descriptions', persona.persona_descriptions);
    if (persona.username !== undefined) settings.username = persona.username;
    if (statements.regexScripts) settings.extension_settings.regex = regexScriptsToUpstream(statements.regexScripts.map(key => entities.find(e => e.key === key)));
    if (statements.dataBank) Object.assign(settings.extension_settings, dataBankToUpstream(byType(TYPE.dataBankFile), statements.dataBank));

    const caps = capabilitiesToUpstream(/** @type {any} */ (model.ext), statements.capabilities ?? {}, connections);
    warnings.push(...caps.warnings);
    Object.assign(settings.extension_settings, caps.settings);

    for (const [path, value] of Object.entries(model.unknown)) put(settings, path, structuredClone(value));
    for (const [key, value] of Object.entries(model.elsewhere)) settings[key] = structuredClone(value);
    return { settings, warnings, sources, connection: Object.fromEntries(connection) };
}

/** Upstream's list of the servers connected to, which `assemble` builds from the server history for upstream's format alone. */
export const SERVER_HISTORY_PATH = 'power_user.servers';

/** Upstream's maps of the personas, which `assemble` builds from the persona entities for upstream's format alone. */
export const PERSONA_MAP_PATHS = Object.freeze(['power_user.personas', 'power_user.persona_descriptions', 'power_user.persona_data']);

const PREFERENCE_CONTAINERS = Object.freeze(['power_user', 'oai_settings', 'textgenerationwebui_settings', 'nai_settings', 'kai_settings', 'horde_settings', 'world_info_settings', 'background', 'personas']);

const CATALOG_PATHS = Object.freeze([
    'proxies', 'selected_proxy', SERVER_HISTORY_PATH, 'power_user.personas',
    'power_user.persona_descriptions', 'power_user.persona_data', 'username',
    'extension_settings.regex',
    'extension_settings.attachments',
    'extension_settings.character_attachments', 'extension_settings.disabled_attachments',
]);

/**
 * @param {string[]} keys
 * @returns {{ kind: 'field', field: string, path: string } | { kind: 'connection', path: string } | { kind: 'catalog', path: string } | { kind: 'ext', key: string } | { kind: 'ignored', path: string } | { kind: 'unknown', key: string } | { kind: 'container' }}
 */
export function unitOfPath(keys) {
    const dotted = keys.join('.');
    if ((keys.length === 1 && [...PREFERENCE_CONTAINERS, 'extension_settings'].includes(keys[0]))
        || (keys.length === 2 && keys[0] === 'power_user' && TEMPLATE_KINDS.includes(keys[1]))) {
        return { kind: 'container' };
    }
    const under = (/** @type {string} */ path) => dotted === path || dotted.startsWith(`${path}.`);
    for (const path of [...DEAD_PATHS, ...DERIVED_PATHS, ...FORMER_SELECTIONS, ...FORMER_CATALOGS]) if (under(path)) return { kind: 'ignored', path };
    for (const path of CATALOG_PATHS) if (under(path)) return { kind: 'catalog', path };
    const setting = settingAtPage(dotted);
    if (setting !== undefined) return { kind: 'field', field: setting, path: dotted };
    const [top, second] = keys;
    if (top === 'extension_settings' && second !== undefined) {
        return { kind: 'ext', key: second };
    }
    if (ELSEWHERE.includes(top)) return { kind: 'ignored', path: top };
    return { kind: 'unknown', key: top };
}

/**
 * @param {unknown} a
 * @param {unknown} b
 */
function canonicalSame(a, b) {
    return a === b || canonicalStringify(a) === canonicalStringify(b);
}

// Upstream settings read but not written back, with why.
/** @type {Readonly<Record<string, string>>} */
export const DOCUMENTED_LOSSES = Object.freeze({
    'oai_settings.proxy_password': 'kept in the secrets store, the chosen secret',
    'selected_proxy.password': 'kept in the secrets store, the saved proxy\'s secret_id',
    'power_user.default_persona': 'read as the user\'s statement of persona',
    'user_avatar': 'read as the user\'s statement of persona',
    'power_user.model_templates_mappings': 'read as the selections of the connection profiles\' presets',
    'extension_settings.connectionManager': 'read as presets',
    ...Object.fromEntries(UPSTREAM_SELECTIONS.map(([, path]) => [path, 'read as the preset switched on at the user\'s level'])),
    'background.animation': 'read as background/animated_thumbnails',
    'power_user.always_force_name2': 'read as instruct/name_reply where instruct mode was off',
    'power_user.instruct.enabled': 'read as the Plain template where instruct mode was off',
    'power_user.instruct.system_same_as_user': 'read as the system sequence and suffix not stated, which are the user\'s',
    ...Object.fromEntries(Object.keys(DERIVED_SEQUENCES).map(key => [`power_user.instruct.${key}`, 'read as not stated where it stood in for another sequence (\'\'), as stated empty where null'])),
    ...Object.fromEntries(Object.keys(FOLDED_CC_KEYS).map(key => [`oai_settings.${key}`, 'read as the setting text completion reads too, when upstream generated with chat completion'])),
    ...Object.fromEntries([CONNECTION_MODEL, CONNECTION_URL].flatMap(declared => declared.schema.page ?? []).map(path => [path, 'read as the connection\'s, where it is the type in use\'s'])),
    ...Object.fromEntries(['oai_settings.chat_completion_source', 'textgenerationwebui_settings.type'].map(path => [path, 'read as the connection\'s type, where its main API shows it'])),
    ...Object.fromEntries([CONNECTION_BYPASS_STATUS_CHECK, CONNECTION_OPENROUTER_PROVIDERS, CONNECTION_OPENROUTER_QUANTIZATIONS, CONNECTION_OPENROUTER_ALLOW_FALLBACKS].map(declared => [declared.schema.page?.[1], 'one setting with the chat completion one, read from the mode in use'])),
});

/**
 * @param {Record<string, any>} settings
 * @param {Record<string, any>} back
 * @returns {{ path: string[], before: unknown, after: unknown }[]}
 */
export function lostLeaves(settings, back) {
    // With instruct mode off the template's values were in no use: read as the Plain template.
    const instructOff = settings.power_user?.instruct?.enabled !== true;
    const skipped = [...DEAD_PATHS, ...DERIVED_PATHS, ...Object.keys(DOCUMENTED_LOSSES), ...ELSEWHERE, instructOff ? 'power_user.instruct' : 'power_user.instruct.enabled'];
    /** @type {{ path: string[], before: unknown, after: unknown }[]} */
    const lost = [];
    /**
     * @param {unknown} value
     * @param {string[]} keys
     */
    const walk = (value, keys) => {
        const dotted = keys.join('.');
        if (keys.length && skipped.some(p => dotted === p || dotted.startsWith(`${p}.`))) return;
        if (value && typeof value === 'object' && !Array.isArray(value) && (keys.length === 0 || Object.keys(value).length > 0)) {
            for (const [key, inner] of Object.entries(value)) walk(inner, [...keys, key]);
            return;
        }
        const after = keys.reduce((v, key) => (v && typeof v === 'object' ? v[key] : undefined), /** @type {any} */ (back));
        // The main and post-history prompts' texts are read as the system prompt's; the list keeps the rest.
        // A saved proxy's password is kept in the secrets store.
        const kept = dotted === 'oai_settings.prompts' ? foldedPrompts(value).prompts
            : dotted === 'proxies' && Array.isArray(value) ? value.map(proxy => (proxy && typeof proxy === 'object' ? Object.fromEntries(Object.entries(proxy).filter(([key]) => key !== 'password')) : proxy)) : value;
        if (!canonicalSame(after, kept)) lost.push({ path: keys, before: value, after });
    };
    walk(settings, []);
    return lost;
}

