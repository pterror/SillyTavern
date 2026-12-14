import { TYPE } from '../library-codes.js';
import { canonicalStringify } from '../../public/scripts/hash-utils.js';
import { settingsToUpdate } from '../../public/scripts/chat-completion-defaults.js';
import { CONTEXT_TEMPLATE_POWER_USER_KEYS, PRESET_EXCLUDED_KEYS, TEXT_PRESET_LENGTH_KEYS } from '../../public/scripts/preset-file-keys.js';
import { THEME_FIELDS } from '../../public/scripts/theme-fields.js';
import { PRESETS, PRESET_LEVEL, orderIdOf, readAlong, resolveField } from '../settings-cascade.js';
import { schemaOf } from '../settings-schemas.js';
import { biasListFromUpstream, biasListToUpstream } from './sampler-presets.js';
import { SECTIONS, holdsSection, presetDraft, presetList, presetOf, presetsIn, sectionFile } from './presets.js';
import { contextWithStoryPrompts, unconvertedWarnings } from './story-string.js';
import { DEFAULT_REASONING_SETTINGS } from '../../public/scripts/reasoning-defaults.js';
import { CC_PREFERENCE_KEYS, COVERED, connectionsFromUpstream, connectionsToUpstream } from './connections.js';
import { capabilitiesFromUpstream, capabilitiesToUpstream } from './capabilities.js';
import { proxiesFromUpstream, proxiesToUpstream, serverHistoryFromUpstream, serverHistoryToUpstream } from './connection-catalogs.js';
import { personasFromUpstream, personasToUpstream } from './personas.js';
import { regexPresetsFromUpstream, regexPresetsToUpstream, regexScriptsFromUpstream, regexScriptsToUpstream } from './regex.js';
import { dataBankFromUpstream, dataBankToUpstream } from './user-data.js';

const FAMILIES = Object.freeze({
    openai: { object: 'oai_settings', selected: 'preset_settings_openai' },
    textgenerationwebui: { object: 'textgenerationwebui_settings', selected: 'preset' },
    novel: { object: 'nai_settings', selected: 'preset_settings_novel' },
    kobold: { object: 'kai_settings', selected: 'preset_settings' },
});

const TEMPLATE_SELECTED = Object.freeze({ instruct: 'preset', context: 'preset', sysprompt: 'name', reasoning: 'name' });

const KOBOLD_NO_PRESET = 'gui';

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
    'power_user.instruct.bind_to_context',
]);

export const DERIVED_PATHS = Object.freeze([
    'accountStorage', 'background.url', 'power_user.chat_template_hash',
    'power_user.context_size_derived', 'power_user.persona_description', 'power_user.persona_description_depth',
    'power_user.persona_description_lorebook', 'power_user.persona_description_position', 'power_user.persona_description_role',
    'world_info_settings.charLore', 'world_info_settings.world_info.charLore',
]);

const ELSEWHERE = Object.freeze(['tags', 'tag_map']);

const TOP_PREFERENCES = Object.freeze(['firstRun', 'currentVersion', 'active_character', 'active_group', 'persona', PRESETS]);

/**
 * @typedef {import('./entity-draft.js').EntityDraft} EntityDraft
 * @typedef {object} UserModel
 * @property {{ level: 'user', overrides: Record<string, unknown> }} user
 * @property {EntityDraft[]} entities
 * @property {Record<string, unknown>} ext
 * @property {Record<string, unknown>} unknown
 * @property {Record<string, unknown>} elsewhere
 * @property {Record<string, any>} statements
 * @property {{ connection: string, value: string }[]} secrets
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
 * @param {Record<string, any>} settings
 * @returns {{ fields: [string, string, string][], selections: [string, string, string][] }}
 */
function bundleLayout(settings) {
    /** @type {[string, string, string][]} */
    const fields = [];
    /** @type {[string, string, string][]} */
    const selections = [];
    for (const [family, { object, selected }] of Object.entries(FAMILIES)) {
        const group = `preset.${family}`;
        selections.push([group, `${object}.${selected}`, family]);
        if (family === 'openai') {
            for (const [presetKey, settingKey] of Object.entries(CC_PRESET_KEYS)) fields.push([group, presetKey, `${object}.${settingKey}`]);
            continue;
        }
        for (const key of Object.keys(settings[object] ?? {})) {
            if (!PRESET_EXCLUDED_KEYS.includes(key)) fields.push([group, key, `${object}.${key}`]);
        }
    }
    for (const kind of Object.keys(TEMPLATE_SELECTED)) {
        const group = `template.${kind}`;
        selections.push([group, `power_user.${kind}.${TEMPLATE_SELECTED[kind]}`, kind]);
        for (const key of Object.keys(settings.power_user?.[kind] ?? {})) {
            if (!PRESET_EXCLUDED_KEYS.includes(key) && key !== 'name') fields.push([group, key, `power_user.${kind}.${key}`]);
        }
        if (kind === 'context') {
            for (const key of CONTEXT_TEMPLATE_POWER_USER_KEYS) fields.push([group, key, `power_user.${key}`]);
        }
    }
    selections.push(['theme', 'power_user.theme', 'theme']);
    for (const key of THEME_FIELDS) fields.push(['theme', key, `power_user.${key}`]);
    return { fields, selections };
}

/** @typedef {import('./presets.js').Presets} Presets */

/**
 * @param {Presets} presets
 * @param {EntityDraft[]} drafts presets made since
 * @returns {Presets}
 */
function withDrafts(presets, drafts) {
    const made = presetsIn(drafts);
    return {
        statements: key => made.statements(key) ?? presets.statements(key),
        named: (section, name) => presets.named(section, name) ?? made.named(section, name),
    };
}

/**
 * @param {unknown} mainApi
 */
function lengthFamily(mainApi) {
    if (mainApi === 'koboldhorde') return 'kobold';
    return mainApi === 'textgenerationwebui' || mainApi === 'novel' || mainApi === 'kobold' ? mainApi : undefined;
}

const TEXT_SECTIONS = Object.freeze(['preset.textgenerationwebui', 'preset.novel', 'preset.kobold']);

/**
 * The places the response and context lengths are read at: every text preset family's presets state them, and only
 * those of the connection's family are read.
 * @param {unknown} mainApi
 * @returns {(place: import('../settings-cascade.js').Place) => boolean}
 */
export function lengthsReadAt(mainApi) {
    const family = lengthFamily(mainApi);
    const others = TEXT_SECTIONS.filter(section => section !== `preset.${family}`);
    return place => place.level !== PRESET_LEVEL || !others.some(section => holdsSection(section, place.overrides ?? {}));
}

/**
 * The closest preset read that holds a section's settings.
 * @param {import('../settings-cascade.js').Place[]} places
 * @param {string} section
 * @param {import('../settings-cascade.js').Catalog} catalog
 * @param {(place: import('../settings-cascade.js').Place) => boolean} [within]
 * @returns {{ key: string, index: number, place: import('../settings-cascade.js').Place } | null} `index`: in the places read
 */
export function sectionPreset(places, section, catalog, within = () => true) {
    const { order, along } = readAlong(places, PRESETS, catalog);
    for (const index of along) {
        const place = order.read[index];
        if (place.level === PRESET_LEVEL && place.id !== undefined && within(place) && holdsSection(section, place.overrides ?? {})) return { key: place.id, index, place };
    }
    return null;
}

const PROFILE_SECTIONS = Object.freeze({ instruct: 'template.instruct', context: 'template.context', sysprompt: 'template.sysprompt', 'reasoning-template': 'template.reasoning' });

const PROFILE_FAMILY = Object.freeze({ cc: 'preset.openai', tc: 'preset.textgenerationwebui' });

const BOUND_SECTIONS = Object.freeze({ instruct: 'template.instruct', context: 'template.context' });

/**
 * Upstream's connection profiles as presets: each selects the presets it names, and the templates bound to its model
 * for the sections it names none of; the rest of it is stated as `connection/<field>`.
 * @param {Record<string, any> | undefined} manager upstream's `extension_settings.connectionManager`
 * @param {Record<string, any> | undefined} bindings upstream's `power_user.model_templates_mappings`
 * @param {Presets} presets
 * @param {(hint: string) => string} newKey
 * @returns {{ drafts: EntityDraft[], warnings: string[] }}
 */
function profilePresets(manager, bindings, presets, newKey) {
    /** @type {EntityDraft[]} */
    const drafts = [];
    /** @type {string[]} */
    const warnings = [];
    /** @type {Set<string>} */
    const bound = new Set();
    const profiles = Array.isArray(manager?.profiles) ? manager.profiles.filter(p => p && typeof p === 'object') : [];
    for (const [index, profile] of profiles.entries()) {
        const label = `connection profile ${JSON.stringify(profile.name ?? profile.id ?? index + 1)}`;
        /** @type {string[]} */
        const selected = [];
        const select = (/** @type {string} */ section, /** @type {unknown} */ name) => {
            if (typeof name !== 'string' || name === '') return;
            const key = presets.named(section, name);
            if (key === undefined) warnings.push(`${label} names ${JSON.stringify(name)}, which is no preset of its kind; left out`);
            else selected.push(key);
        };
        const family = PROFILE_FAMILY[profile.mode];
        if (family) select(family, profile.preset);
        for (const [field, section] of Object.entries(PROFILE_SECTIONS)) select(section, profile[field]);
        const binding = typeof profile.model === 'string' ? bindings?.[profile.model] : undefined;
        if (binding && typeof binding === 'object') {
            bound.add(profile.model);
            for (const [kind, section] of Object.entries(BOUND_SECTIONS)) {
                if (!selected.some(key => holdsSection(section, presets.statements(key) ?? {}))) select(section, binding[kind]);
            }
        }
        /** @type {Record<string, unknown>} */
        const overrides = { [PRESETS]: selected };
        for (const [field, value] of Object.entries(profile)) {
            if (!['id', 'name', 'preset', ...Object.keys(PROFILE_SECTIONS)].includes(field)) overrides[`connection/${field}`] = value;
        }
        const name = typeof profile.name === 'string' && profile.name !== '' ? profile.name : `Connection profile ${index + 1}`;
        drafts.push(presetDraft(newKey(`preset:profile:${profile.id ?? index}`), name, overrides));
    }
    for (const model of Object.keys(bindings ?? {})) {
        if (!bound.has(model)) warnings.push(`the templates bound to the model ${JSON.stringify(model)} are no connection profile's; left out`);
    }
    return { drafts, warnings };
}

/**
 * Upstream's settings as this app's model: upstream's older shapes converted, its connection profiles made presets,
 * then read as the app's own settings (`modelOf`). Only upstream's data goes through here.
 * @param {Record<string, any>} upstream
 * @param {{ presets: Presets, newKey: (hint: string) => string }} options `presets`: those made from upstream's
 *   files, named by the files' names
 * @returns {UserModel}
 */
export function importUpstream(upstream, { presets, newKey }) {
    const settings = structuredClone(upstream);
    /** @type {string[]} */
    const warnings = [];
    /** @type {EntityDraft[]} */
    const entities = [];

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
        const shipped = shippedKey === undefined ? undefined : sectionFile(section, presets.statements(shippedKey) ?? {});
        const values = { ...DEFAULT_REASONING_SETTINGS, ...reasoning };
        if (!shipped) reasoning.name = '';
        else if (['prefix', 'suffix', 'separator'].every(key => values[key] === shipped[key])) {
            reasoning.name = DEFAULT_REASONING_SETTINGS.name;
        } else {
            let name = '[Migrated] Custom';
            let suffix = 1;
            while (presets.named(section, name) !== undefined) name = `[Migrated] Custom (${suffix++})`;
            entities.push(presetDraft(newKey(`preset:${section}:${name}`), name, {
                [`${section}/prefix`]: values.prefix, [`${section}/suffix`]: values.suffix, [`${section}/separator`]: values.separator,
            }));
            reasoning.name = name;
        }
    }

    const profiles = profilePresets(settings.extension_settings?.connectionManager, at(settings, 'power_user.model_templates_mappings'), withDrafts(presets, entities), newKey);
    entities.push(...profiles.drafts);
    warnings.push(...profiles.warnings);
    if (settings.extension_settings) delete settings.extension_settings.connectionManager;
    drop(settings, 'power_user.model_templates_mappings');

    // Upstream's default persona, else its current one, is the user's statement of `persona`.
    const { inUse } = personasFromUpstream({ default_persona: at(settings, 'power_user.default_persona'), user_avatar: settings.user_avatar });
    drop(settings, 'power_user.default_persona');
    delete settings.user_avatar;
    if (inUse !== undefined && settings.persona === undefined) settings.persona = inUse;

    const model = modelOf(settings, { presets: withDrafts(presets, entities), newKey });
    return { ...model, entities: [...entities, ...model.entities], warnings: [...warnings, ...model.warnings] };
}

/**
 * The app's own settings, as the page holds them, as its model. Upstream's older shapes aren't read here. A section's
 * selection replaces the user's selection of a preset holding the section's settings; a value is stated at the user's
 * place when it isn't the one the presets selected give.
 * @param {Record<string, any>} own
 * @param {{ presets: Presets, newKey: (hint: string) => string }} options
 * @returns {UserModel}
 */
export function modelOf(own, { presets, newKey }) {
    const settings = structuredClone(own);
    /** @type {string[]} */
    const warnings = [];
    /** @type {UserModel['user']} */
    const user = { level: 'user', overrides: {} };
    /** @type {EntityDraft[]} */
    const entities = [];
    /** @type {Record<string, any>} */
    const statements = {};

    for (const path of DEAD_PATHS) {
        if (at(settings, path) !== undefined && drop(settings, path)) warnings.push(`${path} is no longer read; dropped`);
    }
    for (const path of DERIVED_PATHS) drop(settings, path);

    const catalog = catalogOf(presets.statements);
    const selection = presetList(settings[PRESETS]);
    delete settings[PRESETS];
    const selecting = () => [{ level: 'user', overrides: { [PRESETS]: { ...selection, items: [...selection.items] } } }];
    const { fields, selections } = bundleLayout(settings);
    for (const [section, path] of selections) {
        const name = at(settings, path);
        drop(settings, path);
        if (section === 'preset.kobold' && name === KOBOLD_NO_PRESET) {
            user.overrides[path] = name;
            continue;
        }
        if (typeof name !== 'string') continue;
        const key = name === '' ? undefined : presets.named(section, name);
        if (key === undefined && name !== '') {
            warnings.push(`${path} names ${JSON.stringify(name)}, which is no preset of its kind; dropped`);
            continue;
        }
        if (key !== undefined && sectionPreset(selecting(), section, catalog)?.key === key) continue;
        selection.items = selection.items.filter(item => !holdsSection(section, presets.statements(item) ?? {}));
        if (key !== undefined) selection.items.push(key);
    }
    if (selection.items.length || selection.minus?.length) user.overrides[PRESETS] = selection.minus?.length ? selection : selection.items;
    const places = selecting();
    /** @type {Set<string>} */
    const seen = new Set();
    for (const [section, field, path] of fields) {
        const value = at(settings, path);
        if (value === undefined) continue;
        const id = `${section}/${field}`;
        seen.add(id);
        drop(settings, path);
        const given = resolveField(places, id, catalog);
        if (given.level !== PRESET_LEVEL || !same(given.value, value)) user.overrides[id] = value;
    }
    const { order, along } = readAlong(places, PRESETS, catalog);
    for (const place of along.map(index => order.read[index]).filter(place => place.level === PRESET_LEVEL)) {
        for (const id of Object.keys(place.overrides ?? {})) {
            const section = SECTIONS.find(s => id.startsWith(`${s}/`));
            if (section === undefined || seen.has(id) || id === `${section}/name`) continue;
            if (section === 'theme' && !THEME_FIELDS.includes(id.slice('theme/'.length))) continue;
            user.overrides[id] = APP_DEFAULT;
        }
    }
    const lengthsAt = lengthsReadAt(settings.main_api);
    for (const setting of Object.values(TEXT_PRESET_LENGTH_KEYS)) {
        const given = resolveField(places, setting, catalog, { within: lengthsAt });
        if (!Object.hasOwn(settings, setting)) {
            if (given.level === PRESET_LEVEL) user.overrides[setting] = APP_DEFAULT;
            continue;
        }
        if (given.level !== PRESET_LEVEL || !same(given.value, settings[setting])) user.overrides[setting] = settings[setting];
        delete settings[setting];
    }

    const ext = settings.extension_settings ?? {};
    const fromConnections = connectionsFromUpstream({
        main_api: settings.main_api,
        oai_settings: settings.oai_settings,
        textgenerationwebui_settings: settings.textgenerationwebui_settings,
        kai_settings: settings.kai_settings,
        nai_settings: settings.nai_settings,
        horde_settings: settings.horde_settings,
        extras: { apiUrl: ext.apiUrl, apiKey: ext.apiKey, autoConnect: ext.autoConnect },
    }, newKey);
    entities.push(...fromConnections.connections);
    statements.textGeneration = fromConnections.textGeneration;
    statements.remembered = fromConnections.remembered;
    for (const key of COVERED.chat.filter(k => !CC_PREFERENCE_KEYS.includes(k))) drop(settings, `oai_settings.${key}`);
    for (const key of [...COVERED.text, 'type']) drop(settings, `textgenerationwebui_settings.${key}`);
    drop(settings, 'kai_settings.api_server');
    drop(settings, 'nai_settings.model_novel');
    delete settings.horde_settings;
    delete settings.main_api;
    for (const key of ['apiUrl', 'apiKey', 'autoConnect']) delete ext[key];
    const fromCapabilities = capabilitiesFromUpstream(ext, entities, newKey);
    entities.push(...fromCapabilities.connections);
    statements.capabilities = fromCapabilities.capabilities;
    statements.sources = [...fromConnections.sources, ...fromCapabilities.connections.map(c => c.key)];
    Object.assign(ext, fromCapabilities.settings);
    statements.secrets = fromConnections.secrets;

    const proxies = proxiesFromUpstream(settings.proxies, settings.selected_proxy);
    entities.push(...proxies.proxies);
    statements.proxy = proxies.selected;
    warnings.push(...proxies.warnings);
    delete settings.proxies;
    delete settings.selected_proxy;

    const servers = serverHistoryFromUpstream(at(settings, 'power_user.servers'));
    entities.push(...servers.servers);
    statements.order = { serverHistory: servers.servers.map(e => e.key) };
    warnings.push(...servers.warnings);
    drop(settings, 'power_user.servers');

    const personas = personasFromUpstream({
        personas: at(settings, 'power_user.personas'),
        persona_descriptions: at(settings, 'power_user.persona_descriptions'),
        persona_data: at(settings, 'power_user.persona_data'),
        user_avatar: typeof settings.persona === 'string' ? settings.persona : undefined,
        username: settings.username,
    });
    entities.push(...personas.personas);
    for (const { owner, persona } of personas.connected) {
        const level = ((statements.levels ??= {})[`${owner.type}:${owner.id}`] ??= {});
        (level.overrides ??= {}).persona = persona;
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
    if (Array.isArray(ext.regex_presets)) {
        const presets = regexPresetsFromUpstream(ext.regex_presets, newKey);
        entities.push(...presets.presets);
        statements.regexPreset = presets.selected;
        statements.regexPresets = presets.presets.map(p => p.key);
        warnings.push(...presets.warnings);
        delete ext.regex_presets;
    }
    if (ext.attachments || ext.character_attachments || ext.disabled_attachments) {
        const bank = dataBankFromUpstream(ext);
        entities.push(...bank.files);
        statements.dataBank = { user: bank.user, characters: bank.characters, disabledElsewhere: bank.disabledElsewhere };
        warnings.push(...bank.warnings);
        for (const key of ['attachments', 'character_attachments', 'disabled_attachments']) delete ext[key];
    }
    const biasPresets = at(settings, 'oai_settings.bias_presets');
    if (biasPresets && typeof biasPresets === 'object') {
        for (const [name, list] of Object.entries(biasPresets)) {
            const bias = biasListFromUpstream(name, /** @type {any} */ (list));
            entities.push(bias.list);
            warnings.push(...bias.warnings);
        }
        drop(settings, 'oai_settings.bias_presets');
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
    /** @type {Record<string, unknown>} */
    const unknown = {};
    for (const [key, value] of Object.entries(settings)) {
        if (TOP_PREFERENCES.includes(key)) {
            user.overrides[key] = value;
        } else if (value && typeof value === 'object' && !Array.isArray(value) && PREFERENCE_CONTAINERS.includes(key)) {
            for (const [inner, innerValue] of Object.entries(value)) {
                if (key === 'power_user' && Object.hasOwn(TEMPLATE_SELECTED, inner) && innerValue && typeof innerValue === 'object') {
                    for (const [k, v] of Object.entries(innerValue)) user.overrides[`power_user.${inner}.${k}`] = v;
                    continue;
                }
                user.overrides[`${key}.${inner}`] = innerValue;
            }
        } else {
            unknown[key] = value;
            warnings.push(`${key} isn't a setting this app knows; kept as it came`);
        }
    }
    return { user, entities, ext: extOut, unknown, elsewhere, statements, secrets: statements.secrets, warnings };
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
 * @param {(key: string) => Record<string, unknown> | undefined} presets
 * @returns {import('../settings-cascade.js').Catalog}
 */
export function catalogOf(presets) {
    return { schemaOf, preset: presets };
}

/**
 * The section a setting named `<section>/<key>` belongs to, and where upstream's settings hold it.
 * @param {string} id
 * @returns {string | undefined}
 */
function upstreamPathOf(id) {
    const section = SECTIONS.find(s => id.startsWith(`${s}/`));
    if (section === undefined) return undefined;
    const field = id.slice(section.length + 1);
    if (field === 'name') return undefined;
    const family = section.startsWith('preset.') ? FAMILIES[section.slice('preset.'.length)] : undefined;
    if (family && section !== 'preset.openai') return `${family.object}.${field}`;
    if (section.startsWith('template.')) return `power_user.${section.slice('template.'.length)}.${field}`;
    return undefined;
}

/**
 * @param {UserModel} model
 * @param {{ extrasApiKey?: string, places?: import('../settings-cascade.js').Place[], within?: (place: import('../settings-cascade.js').Place) => boolean }} [options]
 *   places: every place but the user's and the presets', at the levels of the cascade; within: the places whose
 *   statements of values are read, all when absent
 * @returns {{ settings: Record<string, any>, warnings: string[], sources: Record<string, string> }}
 */
export function assemble(model, { extrasApiKey, places: closer = [], within = () => true } = {}) {
    /** @type {string[]} */
    const warnings = [];
    /** @type {Record<string, any>} */
    const settings = {};
    const { user, entities, statements } = model;
    const byType = (/** @type {number} */ type) => entities.filter(e => e.type === type);

    const connections = userConnections(model);
    const flat = connectionsToUpstream(connections, { textGeneration: statements.textGeneration, remembered: statements.remembered, extrasApiKey });
    const mainApi = flat.main_api;
    settings.main_api = flat.main_api;
    for (const object of ['oai_settings', 'textgenerationwebui_settings', 'kai_settings', 'nai_settings', 'horde_settings']) settings[object] = flat[object];
    settings.extension_settings = { ...flat.extras };

    const { fields, selections } = bundleLayout({});
    const catalog = catalogOf(presetsIn(entities).statements);
    const names = new Map(byType(TYPE.preset).map(e => [e.key, presetOf(e).name]));
    const stating = [...closer, { level: 'user', overrides: user.overrides }];
    /** @type {Record<string, string>} */
    const sources = {};
    const sourceOf = (/** @type {import('../settings-cascade.js').Place} */ place) => (place.level === 'character' && place.id?.startsWith('group:') ? 'group' : orderIdOf(place));
    const lengthsAt = lengthsReadAt(mainApi);
    /**
     * @param {string} id
     * @param {string} [path]
     */
    const resolved = (id, path) => {
        const lengths = Object.values(TEXT_PRESET_LENGTH_KEYS).includes(id);
        const r = resolveField(stating, id, catalog, { within: lengths ? place => within(place) && lengthsAt(place) : within });
        if (path && r.index !== -1 && !isAppDefault(r.value)) sources[path] = sourceOf(r.order.read[r.index]);
        return r.value;
    };
    const { order, along } = readAlong(stating, PRESETS, catalog);
    const layoutPaths = new Map(fields.map(([group, field, path]) => [`${group}/${field}`, path]));
    for (const id of order.read.flatMap(place => Object.keys(place.overrides ?? {}))) {
        if (layoutPaths.has(id)) continue;
        const path = upstreamPathOf(id);
        if (path !== undefined) layoutPaths.set(id, path);
    }
    for (const [id, path] of layoutPaths) {
        const value = resolved(id, path);
        if (value !== undefined && !isAppDefault(value)) put(settings, path, structuredClone(value));
    }
    for (const [section, path] of selections) {
        const chosen = sectionPreset(stating, section, catalog, within);
        if (chosen === null) continue;
        put(settings, path, names.get(chosen.key) ?? chosen.key);
        const selector = along.map(index => order.read[index]).find(place => presetList(place.overrides?.[PRESETS]).items.includes(chosen.key));
        if (selector) sources[path] = sourceOf(selector);
    }
    for (const setting of Object.values(TEXT_PRESET_LENGTH_KEYS)) {
        const value = resolved(setting, setting);
        if (value !== undefined && !isAppDefault(value)) settings[setting] = value;
    }

    for (const path of new Set(stating.flatMap(place => Object.keys(place.overrides ?? {})))) {
        // Stores may still hold `ext:variables`, the retired global variables' other settings.
        if (path.includes('/') || path.startsWith('ext:') || Object.values(TEXT_PRESET_LENGTH_KEYS).includes(path)) continue;
        const value = resolved(path, path);
        if (value === undefined) continue;
        put(settings, path, structuredClone(value));
    }

    const { proxies, selected_proxy } = proxiesToUpstream(byType(TYPE.proxy), statements.proxy);
    settings.proxies = proxies;
    if (selected_proxy) settings.selected_proxy = selected_proxy;
    const ordered = (/** @type {number} */ type, /** @type {string[] | undefined} */ order) => {
        const all = byType(type);
        return order ? [...all].sort((a, b) => order.indexOf(a.key) - order.indexOf(b.key)) : all;
    };
    const servers = ordered(TYPE.serverHistory, statements.order?.serverHistory);
    if (servers.length) put(settings, 'power_user.servers', serverHistoryToUpstream(servers));
    const connected = Object.entries(statements.levels ?? {}).flatMap(([owner, level]) => {
        const persona = level.overrides?.persona;
        const colon = owner.indexOf(':');
        return typeof persona === 'string' ? [{ owner: { type: /** @type {'character' | 'group'} */ (owner.slice(0, colon)), id: owner.slice(colon + 1) }, persona }] : [];
    });
    const persona = personasToUpstream(byType(TYPE.persona), { inUse: settings.persona, connected, username: statements.username });
    put(settings, 'power_user.persona_data', persona.persona_data);
    put(settings, 'power_user.personas', persona.personas);
    put(settings, 'power_user.persona_descriptions', persona.persona_descriptions);
    if (persona.username !== undefined) settings.username = persona.username;
    if (statements.regexScripts) settings.extension_settings.regex = regexScriptsToUpstream(statements.regexScripts.map(key => entities.find(e => e.key === key)));
    if (statements.regexPresets) settings.extension_settings.regex_presets = regexPresetsToUpstream(statements.regexPresets.map(key => entities.find(e => e.key === key)), statements.regexPreset);
    if (statements.dataBank) Object.assign(settings.extension_settings, dataBankToUpstream(byType(TYPE.dataBankFile), statements.dataBank));
    const biasLists = byType(TYPE.biasList);
    if (biasLists.length) settings.oai_settings.bias_presets = Object.fromEntries(biasLists.map(list => [list.key, biasListToUpstream(list)]));

    const caps = capabilitiesToUpstream(/** @type {any} */ (model.ext), statements.capabilities ?? {}, connections);
    warnings.push(...caps.warnings);
    Object.assign(settings.extension_settings, caps.settings);

    for (const [key, value] of Object.entries(model.unknown)) settings[key] = structuredClone(value);
    for (const [key, value] of Object.entries(model.elsewhere)) settings[key] = structuredClone(value);
    return { settings, warnings, sources };
}

const PREFERENCE_CONTAINERS = Object.freeze(['power_user', 'oai_settings', 'textgenerationwebui_settings', 'nai_settings', 'kai_settings', 'world_info_settings', 'background', 'personas']);

const CATALOG_PATHS = Object.freeze([
    'proxies', 'selected_proxy', 'power_user.servers', 'power_user.personas',
    'power_user.persona_descriptions', 'power_user.persona_data', 'username',
    'oai_settings.bias_presets', 'extension_settings.regex',
    'extension_settings.regex_presets', 'extension_settings.attachments',
    'extension_settings.character_attachments', 'extension_settings.disabled_attachments',
]);

/**
 * @param {string[]} keys
 * @returns {{ kind: 'field', field: string, path: string } | { kind: 'selection', group: string, path: string } | { kind: 'connection', path: string } | { kind: 'catalog', path: string } | { kind: 'ext', key: string } | { kind: 'ignored', path: string } | { kind: 'unknown', key: string } | { kind: 'container' }}
 */
export function unitOfPath(keys) {
    const dotted = keys.join('.');
    if ((keys.length === 1 && [...PREFERENCE_CONTAINERS, 'extension_settings'].includes(keys[0]))
        || (keys.length === 2 && keys[0] === 'power_user' && Object.hasOwn(TEMPLATE_SELECTED, keys[1]))) {
        return { kind: 'container' };
    }
    const under = (/** @type {string} */ path) => dotted === path || dotted.startsWith(`${path}.`);
    for (const path of [...DEAD_PATHS, ...DERIVED_PATHS]) if (under(path)) return { kind: 'ignored', path };
    for (const path of CATALOG_PATHS) if (under(path)) return { kind: 'catalog', path };
    const { selections } = bundleLayout({});
    for (const [group, path] of selections) if (dotted === path) return { kind: 'selection', group, path };
    const [top, second, third] = keys;
    if (Object.values(TEXT_PRESET_LENGTH_KEYS).includes(top) && keys.length === 1) return { kind: 'field', field: top, path: top };
    if (top === 'main_api' || top === 'horde_settings') return { kind: 'connection', path: top };
    if (top === 'oai_settings' && second !== undefined) {
        if (COVERED.chat.includes(second) && !CC_PREFERENCE_KEYS.includes(second)) return { kind: 'connection', path: `oai_settings.${second}` };
        const presetKey = Object.keys(CC_PRESET_KEYS).find(key => CC_PRESET_KEYS[key] === second);
        if (presetKey) return { kind: 'field', field: `preset.openai/${presetKey}`, path: `oai_settings.${second}` };
    }
    if (top === 'textgenerationwebui_settings' && (COVERED.text.includes(second) || second === 'type')) return { kind: 'connection', path: `${top}.${second}` };
    if ((top === 'kai_settings' && second === 'api_server') || (top === 'nai_settings' && second === 'model_novel')) return { kind: 'connection', path: `${top}.${second}` };
    const family = Object.keys(FAMILIES).find(f => f !== 'openai' && FAMILIES[f].object === top);
    if (family && second !== undefined && !PRESET_EXCLUDED_KEYS.includes(second)) return { kind: 'field', field: `preset.${family}/${second}`, path: `${top}.${second}` };
    if (top === 'power_user' && second !== undefined) {
        if (Object.hasOwn(TEMPLATE_SELECTED, second) && third !== undefined && !PRESET_EXCLUDED_KEYS.includes(third) && third !== 'name') {
            return { kind: 'field', field: `template.${second}/${third}`, path: `power_user.${second}.${third}` };
        }
        if (Object.hasOwn(TEMPLATE_SELECTED, second) && third !== undefined) return { kind: 'field', field: `power_user.${second}.${third}`, path: `power_user.${second}.${third}` };
        if (CONTEXT_TEMPLATE_POWER_USER_KEYS.includes(second)) return { kind: 'field', field: `template.context/${second}`, path: `power_user.${second}` };
        if (THEME_FIELDS.includes(second)) return { kind: 'field', field: `theme/${second}`, path: `power_user.${second}` };
    }
    if (top === 'extension_settings' && second !== undefined) {
        if (['apiUrl', 'apiKey', 'autoConnect'].includes(second)) return { kind: 'connection', path: `extension_settings.${second}` };
        return { kind: 'ext', key: second };
    }
    if (PREFERENCE_CONTAINERS.includes(top) && second !== undefined) return { kind: 'field', field: `${top}.${second}`, path: `${top}.${second}` };
    if (TOP_PREFERENCES.includes(top)) return { kind: 'field', field: top, path: top };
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
    'power_user.default_persona': 'read as the user\'s statement of persona',
    'user_avatar': 'read as the user\'s statement of persona',
    'power_user.model_templates_mappings': 'read as the selections of the connection profiles\' presets',
    'extension_settings.connectionManager': 'read as presets',
});

/**
 * @param {Record<string, any>} settings
 * @param {Record<string, any>} back
 * @returns {{ path: string[], before: unknown, after: unknown }[]}
 */
export function lostLeaves(settings, back) {
    const skipped = [...DEAD_PATHS, ...DERIVED_PATHS, ...Object.keys(DOCUMENTED_LOSSES), ...ELSEWHERE];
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
        if (!canonicalSame(after, value)) lost.push({ path: keys, before: value, after });
    };
    walk(settings, []);
    return lost;
}

/**
 * @param {Record<string, any>} settings
 * @returns {{ group: string, name: string }[]}
 */
export function selectedBundles(settings) {
    return bundleLayout({}).selections
        .map(([group, path]) => ({ group, name: at(settings, path) }))
        .filter(({ group, name }) => typeof name === 'string' && !(group === 'preset.kobold' && name === KOBOLD_NO_PRESET));
}
