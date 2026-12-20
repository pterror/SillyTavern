// What check-lost-settings.mjs compares and restore-lost-settings.mjs restores: a user's settings model against the
// one today's importer makes of the upstream originals in settings.before-model/. Import after setConfigFilePath.
import fs from 'node:fs';
import path from 'node:path';

const { TYPE } = await import('../src/library-codes.js');
const { ANY_SETTING, readAlong, resolveField, singlesOf } = await import('../src/settings-cascade.js');
const { SECTIONS, SECTION_LABELS, inSection, presetOf, presetsIn } = await import('../src/settings-model/presets.js');
const { catalogOf, isAppDefault } = await import('../src/settings-model/settings-compat.js');
const { upstreamModel } = await import('../src/settings-document.js');
const { keyOf } = await import('../src/settings-model/keys.js');
const { upstreamActiveSecret } = await import('../src/endpoints/secrets.js');
const { FILES_ASIDE } = await import('../src/settings-store.js');
const { BUNDLE_FOLDERS } = await import('../src/bundle-files.js');
const { foldedPrompts } = await import('../src/settings-model/merged-prompts.js');
const { canonicalStringify } = await import('../public/scripts/hash-utils.js');
const { CONVERTED_SETTINGS, valueFromUpstream } = await import('../public/scripts/upstream-values.js');
const { pagePathsOf, schemaOf } = await import('../public/scripts/setting-schemas.js');
const { CONNECTION_MODE, CONNECTION_TYPE, CONNECTION_URL } = await import('../public/scripts/settings.js');

/** @typedef {import('../src/settings-model/settings-compat.js').UserModel} UserModel */
/** @typedef {{ key: string, name: string, statements: import('../src/settings-cascade.js').Statement[] }} Preset */

export const SWITCH = 'on:preset:';
/** `newKey` hint prefixes of presets the importer makes of upstream's connection profiles and text completion servers. */
export const PROFILE_HINT = 'preset:profile:';
export const SERVER_HINT = 'preset:server:';

const TEMPLATES = SECTIONS.filter(section => section.startsWith('template.'));
const TEMPLATE_LABELS = new Set(TEMPLATES.map(section => SECTION_LABELS[/** @type {keyof typeof SECTION_LABELS} */ (section)]));
const SERVER_CORE = Object.freeze([CONNECTION_TYPE, CONNECTION_MODE, CONNECTION_URL].map(setting => setting.name));

/** Equal as JSON regardless of key order. @param {unknown} a @param {unknown} b */
export const same = (a, b) => a === b || canonicalStringify(a) === canonicalStringify(b);

/** @param {string} name @param {unknown} value */
export const isDefault = (name, value) => value === undefined || isAppDefault(value) || same(value, schemaOf(name)?.default);

/** @param {Record<string, any>} object @param {string} dotted */
export const at = (object, dotted) => dotted.split('.').reduce((value, key) => (value && typeof value === 'object' ? value[key] : undefined), object);

/**
 * Upstream's settings as set aside: the split settings/ folder, else settings.json.
 * @param {string} aside
 * @returns {Record<string, any> | undefined}
 */
export function readUpstream(aside) {
    const dir = path.join(aside, 'settings');
    if (fs.existsSync(dir)) {
        return Object.fromEntries(fs.readdirSync(dir).filter(file => file.endsWith('.json')).sort()
            .map(file => [file.slice(0, -'.json'.length), JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8'))]));
    }
    const file = path.join(aside, 'settings.json');
    return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : undefined;
}

/**
 * Upstream settings with prompts folded and CONVERTED_SETTINGS in our forms, as `importUpstream` reads them.
 * @param {Record<string, any>} settings
 */
export function inOurForms(settings) {
    const out = structuredClone(settings);
    if (out.oai_settings && Object.hasOwn(out.oai_settings, 'prompts')) out.oai_settings.prompts = foldedPrompts(out.oai_settings.prompts).prompts;
    for (const name of CONVERTED_SETTINGS) {
        for (const page of pagePathsOf(name)) {
            const keys = page.split('.');
            const last = /** @type {string} */ (keys.pop());
            const parent = at(out, keys.join('.'));
            if (parent && typeof parent === 'object' && Object.hasOwn(parent, last)) parent[last] = valueFromUpstream(name, parent[last]);
        }
    }
    return out;
}

/**
 * Resolves settings at the user level: the value, where APP_DEFAULT is the default (a `defaultFrom` setting's
 * resolved value), and the preset giving it, if any.
 * @param {UserModel} model
 */
export function resolverOf(model) {
    const catalog = catalogOf(presetsIn(model.entities).statements);
    const user = [{ level: 'user', statements: model.user.statements }];
    /** @returns {{ value: unknown, preset: string | undefined }} */
    const resolve = (/** @type {string} */ name, /** @type {string[]} */ deriving = []) => {
        const r = resolveField(user, name, catalog);
        const from = schemaOf(name)?.defaultFrom;
        const value = !isAppDefault(r.value) ? r.value
            : typeof from === 'string' && !deriving.includes(from) ? resolve(from, [name, ...deriving]).value : schemaOf(name)?.default;
        return { value, preset: r.level === 'preset' ? /** @type {string} */ (r.place) : undefined };
    };
    return (/** @type {string} */ name) => resolve(name);
}

/**
 * Keys of the presets the user level switches on, directly or through other presets.
 * @param {UserModel} model
 */
export function enabledPresets(model) {
    return readAlong([{ level: 'user', statements: model.user.statements }], ANY_SETTING, catalogOf(presetsIn(model.entities).statements)).order.presets;
}

/** @param {UserModel} model @returns {Preset[]} */
export const presetsOf = model => model.entities.filter(e => e.type === TYPE.preset).map(presetOf);

/** Keys of the presets `statements` switch on, in order. @param {{ statements: any[] }} place */
export const switchedKeys = place => place.statements
    .filter(s => s.set === true && s.value === true && typeof s.aspect === 'string' && s.aspect.startsWith(SWITCH))
    .map(s => s.aspect.slice(SWITCH.length));

/**
 * The model today's importer makes of the user's set-aside originals, and the `newKey` hint of each key it made.
 * @param {string} handle
 * @param {string} root user folder
 * @returns {{ upstream: Record<string, any>, was: UserModel, hints: Map<string, string>, warnings: string[], skipped: import('../src/settings-model/presets.js').Skipped[] } | undefined}
 */
export function upstreamOf(handle, root) {
    const aside = path.join(root, FILES_ASIDE);
    const upstream = readUpstream(aside);
    if (!upstream) return undefined;
    /** @type {Map<string, string>} */
    const hints = new Map();
    const newKey = (/** @type {string} */ hint) => {
        const key = keyOf(handle, hint);
        hints.set(key, hint);
        return key;
    };
    const folders = Object.fromEntries(Object.values(BUNDLE_FOLDERS).map(key => [key, path.join(aside, key)]));
    const { made, warnings, skipped } = upstreamModel(upstream, folders, { newKey, activeSecret: key => upstreamActiveSecret({ root }, key) });
    return { upstream, was: made, hints, warnings, skipped };
}

/**
 * `name` without a template label repair-converted-settings.mjs merged away ("Gemma 4 (Instruct)" -> "Gemma 4").
 * @param {string} name
 */
export function plainName(name) {
    const found = /^(.*) \(([^()]*)\)$/.exec(name);
    return found && TEMPLATE_LABELS.has(found[2]) ? found[1] : name;
}

/** @param {Preset} preset */
const serverCore = preset => {
    const stated = singlesOf(preset);
    return canonicalStringify(SERVER_CORE.map(name => stated[name] ?? null));
};

/** True if the preset states template settings only, as the presets the repair merged do. @param {Preset} preset */
const templateOnly = preset => preset.statements.length > 0 && Object.keys(singlesOf(preset)).length === preset.statements.length
    && Object.keys(singlesOf(preset)).every(field => TEMPLATES.some(section => inSection(section, field)));

/** True if the preset states connection settings only, like a text completion server's or a "<type> connection". @param {Preset} preset */
const connectionOnly = preset => preset.statements.length > 0 && Object.keys(singlesOf(preset)).length === preset.statements.length
    && Object.keys(singlesOf(preset)).every(name => name.startsWith('connection/'));

/**
 * The stored preset holding what imported preset `preset` held: the one of its key, else its name, else its name
 * without a merged template label; a text completion server's, else the one stating its connection type, mode and URL
 * (repairs keep those in presets named "<type> connection"). Only the key match may be a connection
 * profile's preset.
 * @param {Preset} preset
 * @param {Preset[]} stored
 * @param {Map<string, string>} hints `newKey` hints of the imported keys
 * @returns {Preset | undefined}
 */
export function counterpartOf(preset, stored, hints) {
    const free = stored.filter(p => !(hints.get(p.key) ?? '').startsWith(PROFILE_HINT));
    return stored.find(p => p.key === preset.key)
        ?? free.find(p => p.name === preset.name)
        ?? free.find(p => p.name !== preset.name && p.name === plainName(preset.name) && templateOnly(p))
        ?? ((hints.get(preset.key) ?? '').startsWith(SERVER_HINT) ? free.find(p => connectionOnly(p) && serverCore(p) === serverCore(preset)) : undefined);
}
