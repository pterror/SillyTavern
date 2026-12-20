// Readers for pre-preset (54a149325) store records and set-aside upstream settings, used by
// convert-settings-statements.mjs, restore-theme-choices.mjs and restore-theme-colors.mjs. `FORMER_TYPES` entities: sampler preset `<api>:<name>` (prompts, prompt orders and logit
// bias as part entities), template `<kind>:<name>`, theme `<name>`. Choices referenced them by entity id (`b:<section>`
// at the user, owner `bundles`) or by key (tab/device/world `bundles`, chat `bundle:<section>`). Connection profiles,
// per-source connections and model-template bindings were entities too.
import fs from 'node:fs';
import path from 'node:path';

import sanitize from 'sanitize-filename';

import { TYPE } from '../src/library-codes.js';
import { itemField } from '../src/entity-values.js';
import { singlesOf } from '../src/settings-cascade.js';
import { SECTION_LABELS, holdsSection, presetsFromFiles, sectionStatements } from '../src/settings-model/presets.js';
import { THEME_FIELDS } from '../public/scripts/theme-fields.js';
import { BUNDLE_FOLDERS } from '../src/bundle-files.js';
import { FILES_ASIDE } from '../src/settings-store.js';
import { apiOfConnectionType } from '../src/settings-model/connection-catalogs.js';
import { CONNECTION_TYPES, connectionOfPage, modeOf, pickersOf, typeOfPickers } from '../public/scripts/connection-settings.js';
import { CONNECTION_MODE, CONNECTION_MODEL, CONNECTION_TYPE, CONNECTION_URL } from '../public/scripts/settings.js';

export const FORMER_TYPES = Object.freeze([TYPE.samplerPreset, TYPE.template, TYPE.theme]);

/** User field prefix for a section choice. */
export const CHOICE = 'b:';
/** Chat key prefix for a section choice. */
export const CHAT_CHOICE = 'bundle:';

const DEFINED = 'model:defined';
const EMPTY_LIST = 'list:';
/** List indexes of part entities; SCALAR_LISTS: per-API keys of JSON-text lists, by list index. */
const PART_LISTS = Object.freeze({ bias: 4, prompts: 5, orders: 6 });
const SCALAR_LISTS = Object.freeze({
    openai: [],
    textgenerationwebui: ['sampler_order', 'samplers', 'sampler_priority', 'samplers_priorities'],
    novel: ['order'],
    kobold: ['sampler_order'],
});
/** Sampler preset field referencing a connection entity; dropped (presets no longer hold connections). */
const CONNECTION_REF = 'connection';

/**
 * @typedef {{ section: string, name: string, file: Record<string, unknown> }} FormerRecord
 * @typedef {{ values: Record<string, unknown>, lists: Record<number, any[]> }} Read
 */

/**
 * Reads values and lists; lists in `partLists` are read recursively as part entities.
 * @param {any} lib
 * @param {any} entity
 * @param {number[]} partLists
 * @returns {Promise<Read>}
 */
async function readEntity(lib, entity, partLists = []) {
    /** @type {Record<string, unknown>} */
    const values = {};
    /** @type {Map<number, string>} */
    const texts = new Map();
    /** @type {Record<number, any[]>} */
    const lists = {};
    for (const v of entity.values) {
        if (typeof v.field === 'number' && v.field >= 1024) {
            texts.set(v.field, v.text);
            continue;
        }
        if (v.field === DEFINED || typeof v.field !== 'string' || v.field.startsWith('\u0001')) continue;
        if (v.field.startsWith(EMPTY_LIST)) {
            lists[Number(v.field.slice(EMPTY_LIST.length))] ??= [];
            continue;
        }
        values[v.field] = v.text !== undefined ? v.text : JSON.parse(v.json);
    }
    /** @type {Record<number, { item: number, position: number }[]>} */
    const byList = {};
    for (const item of entity.items ?? []) (byList[item.list] ??= []).push(item);
    for (const [list, items] of Object.entries(byList)) {
        items.sort((a, b) => a.position - b.position);
        if (partLists.includes(Number(list))) {
            const parts = await lib.entities(items.map(i => BigInt(i.item)));
            lists[Number(list)] = await Promise.all(parts.filter((/** @type {any} */ part) => part && part.values.some((/** @type {any} */ v) => v.field === DEFINED))
                .map((/** @type {any} */ part) => readEntity(lib, part).then(read => ({ key: part.key, ...read }))));
        } else lists[Number(list)] = items.map(i => texts.get(itemField(Number(list), i.item)) ?? '');
    }
    return { values, lists };
}

/**
 * Part keys are `<holder>:<id>` (`<holder>:#…` when there was no id); restores `idField` from the key.
 * @param {{ key: string, values: Record<string, unknown> }} part
 * @param {string} holder preset key
 * @param {string} idField
 */
function partRecord(part, holder, idField) {
    if (Object.hasOwn(part.values, idField) || part.key.startsWith(`${holder}:#`)) return { ...part.values };
    return { [idField]: part.key.slice(holder.length + 1), ...part.values };
}

/**
 * Rebuilds the upstream preset file (54a149325^ `presetToUpstream`), without CONNECTION_REF.
 * @param {string} key
 * @param {Read} read
 */
function samplerFile(key, read) {
    const api = key.slice(0, key.indexOf(':'));
    const file = { ...read.values };
    delete file[CONNECTION_REF];
    (SCALAR_LISTS[/** @type {keyof typeof SCALAR_LISTS} */ (api)] ?? []).forEach((listKey, list) => {
        if (read.lists[list]) file[listKey] = read.lists[list].map(text => JSON.parse(text));
    });
    if (api === 'openai') {
        if (read.lists[PART_LISTS.prompts]) file.prompts = read.lists[PART_LISTS.prompts].map(part => partRecord(part, key, 'identifier'));
        if (read.lists[PART_LISTS.orders]) {
            file.prompt_order = read.lists[PART_LISTS.orders].map(order => {
                const off = new Set(order.lists[1] ?? []);
                return { ...order.values, order: (order.lists[0] ?? []).map((/** @type {string} */ identifier) => ({ identifier, enabled: !off.has(identifier) })) };
            });
        }
    } else if (read.lists[PART_LISTS.bias]) file.logit_bias = read.lists[PART_LISTS.bias].map(part => partRecord(part, key, 'id'));
    return file;
}

/**
 * Indexes former records by entity id and by section+key. With `root`, set-aside files with no stored record
 * (`asideRecords`) are included, by key and by the id of a value-less entity with that key if any.
 * @param {any} lib
 * @param {(lib: any, type: number) => AsyncIterable<any>} entitiesOf
 * @param {string} [root] user folder
 */
export async function formerRecords(lib, entitiesOf, root) {
    /** @type {Map<string, FormerRecord>} */
    const byId = new Map();
    /** @type {Map<string, FormerRecord>} */
    const byKey = new Map();
    /** @type {Map<string, string>} `${section}\0${key}` -> id, for entities without values */
    const undefinedIds = new Map();
    /** @type {Map<string, string>} id -> name */
    const nameById = new Map();
    for (const type of FORMER_TYPES) {
        for await (const entity of entitiesOf(lib, type)) {
            const colon = entity.key.indexOf(':');
            nameById.set(String(entity.id), type === TYPE.theme ? entity.key : entity.key.slice(colon + 1));
            if (!entity.values.some((/** @type {any} */ v) => v.field === DEFINED)) {
                const section = type === TYPE.theme ? 'theme' : `${type === TYPE.template ? 'template' : 'preset'}.${entity.key.slice(0, colon)}`;
                undefinedIds.set(`${section}\u0000${entity.key}`, String(entity.id));
                continue;
            }
            /** @type {FormerRecord} */
            let record;
            if (type === TYPE.theme) record = { section: 'theme', name: entity.key, file: (await readEntity(lib, entity)).values };
            else if (type === TYPE.template) record = { section: `template.${entity.key.slice(0, colon)}`, name: entity.key.slice(colon + 1), file: (await readEntity(lib, entity)).values };
            else record = { section: `preset.${entity.key.slice(0, colon)}`, name: entity.key.slice(colon + 1), file: samplerFile(entity.key, await readEntity(lib, entity, Object.values(PART_LISTS))) };
            byId.set(String(entity.id), record);
            byKey.set(`${record.section}\u0000${entity.key}`, record);
        }
    }
    const aside = root === undefined ? [] : await asideRecords(lib, root);
    for (const record of aside) {
        const [head, kind = ''] = record.section.split('.');
        const { key } = ENTITY_OF_SECTION[/** @type {keyof typeof ENTITY_OF_SECTION} */ (head)](kind, record.name);
        byKey.set(`${record.section}\u0000${key}`, record);
        const id = undefinedIds.get(`${record.section}\u0000${key}`);
        if (id !== undefined) byId.set(id, record);
    }
    const stored = [...byId.values()].filter(record => !aside.includes(record));
    return {
        /** Stored records (FORMER_TYPES order, then key order), then set-aside files. */
        all: [...stored, ...aside],
        /**
         * Entity name if `ref` is a known id, else `ref` as a string.
         * @param {unknown} ref
         */
        nameOf: ref => nameById.get(String(ref)) ?? String(ref),
        /**
         * Looks up by id, then by key.
         * @param {string} section
         * @param {unknown} ref
         * @returns {FormerRecord | undefined}
         */
        chosen(section, ref) {
            const byIdFound = byId.get(String(ref));
            return byIdFound?.section === section ? byIdFound : byKey.get(`${section}\u0000${String(ref)}`);
        },
    };
}

/**
 * Resolves a former choice to a preset: `presetNamed` if one exists, else a new one made from the record's file as an
 * import would (`presetsFromFiles`).
 * @param {FormerRecord} record
 * @param {{ names: Map<string, string>, presets: Map<string, any[]>, taken: Set<string>, newKey: (hint: string) => string, biasKeyOf?: (name: string) => string | undefined }} into
 *   existing presets (keys by name, lists by key, taken names; all mutated); `biasKeyOf` resolves a chat completion
 *   file's bias list selection
 * @returns {{ key: string, draft?: import('../src/settings-model/entity-draft.js').EntityDraft, name?: string, warnings: string[], skipped: import('../src/settings-model/presets.js').Skipped[] }}
 */
export function presetOfRecord(record, into) {
    const { section, name, file } = record;
    const key = presetNamed(section, name, into);
    if (key !== undefined) return { key, warnings: [], skipped: [] };
    const made = presetsFromFiles(each => (each === section ? [{ name, file }] : []), into.newKey, into.taken, into.biasKeyOf);
    const [draft] = made.drafts;
    const madeName = String(draft.values.name);
    into.taken.add(madeName);
    into.names.set(madeName, draft.key);
    into.presets.set(draft.key, /** @type {any[]} */ (draft.values.statements));
    return { key: draft.key, draft, name: madeName, warnings: made.warnings, skipped: made.skipped };
}

/**
 * Finds the preset for a section's named file: the key `presetsFromFiles` would give it, else a preset named `name`
 * or `name (<section label>)` that holds the section.
 * @param {string} section
 * @param {string} name
 * @param {{ names: Map<string, string>, presets: Map<string, any[]>, newKey: (hint: string) => string }} into
 * @returns {string | undefined}
 */
export function presetNamed(section, name, into) {
    const holds = (/** @type {string | undefined} */ key) => key !== undefined && into.presets.has(key) && holdsSection(section, singlesOf({ statements: into.presets.get(key) ?? [] }));
    const own = into.newKey(`preset:${section}:${name}`);
    if (holds(own)) return own;
    for (const candidate of [name, `${name} (${SECTION_LABELS[/** @type {keyof typeof SECTION_LABELS} */ (section)]})`]) {
        if (holds(into.names.get(candidate))) return into.names.get(candidate);
    }
    return undefined;
}

/** Section head -> former entity type and key for a file name (54a149325^ `bundleEntityOf`). */
const ENTITY_OF_SECTION = Object.freeze({
    preset: (/** @type {string} */ kind, /** @type {string} */ name) => ({ type: TYPE.samplerPreset, key: `${kind}:${name}` }),
    template: (/** @type {string} */ kind, /** @type {string} */ name) => ({ type: TYPE.template, key: `${kind}:${name}` }),
    theme: (/** @type {string} */ _kind, /** @type {string} */ name) => ({ type: TYPE.theme, key: name }),
});

/**
 * Files set aside in FILES_ASIDE when records were made from them (fe0c05c9b to 54a149325) that have no stored record.
 * Files re-set-aside with a suffix are skipped; the stored record of that name wins.
 * @param {any} lib
 * @param {string} root user folder
 * @returns {Promise<FormerRecord[]>}
 */
export async function asideRecords(lib, root) {
    /** @type {FormerRecord[]} */
    const out = [];
    for (const [section, folder] of Object.entries(BUNDLE_FOLDERS)) {
        const dir = path.join(root, FILES_ASIDE, folder);
        if (!fs.existsSync(dir)) continue;
        const [head, kind = ''] = section.split('.');
        const entityOf = ENTITY_OF_SECTION[/** @type {keyof typeof ENTITY_OF_SECTION} */ (head)];
        for (const file of fs.readdirSync(dir).filter(name => name.endsWith('.json')).sort()) {
            const name = file.slice(0, -'.json'.length);
            const { type, key } = entityOf(kind, name);
            if ((await lib.entity(type, key))?.values.some((/** @type {any} */ v) => v.field === DEFINED)) continue;
            try {
                out.push({ section, name, file: JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8')) });
            } catch {
                console.error(`skipped ${JSON.stringify(path.join(FILES_ASIDE, folder, file))} invalid_json`);
            }
        }
    }
    return out;
}

/** Profile fields holding a former entity id (54a149325^ refs.js). */
const PROFILE_REFS = Object.freeze(['preset', 'instruct', 'context', 'sysprompt', 'reasoning-template', 'proxy', 'regex-preset']);
/** Keyed `<kind>:<name>`; upstream profiles use the bare name. */
const KIND_PREFIXED = Object.freeze(['preset', 'instruct', 'context', 'sysprompt', 'reasoning-template']);

/**
 * @param {any} lib
 * @param {unknown} ref entity id as a decimal string
 * @returns {Promise<any>} undefined if not found
 */
async function entityOfRef(lib, ref) {
    if (typeof ref !== 'string' || !/^\d+$/.test(ref)) return undefined;
    const [entity] = await lib.entities([BigInt(ref)]);
    return entity ?? undefined;
}

/**
 * Connection profile entities (b21a31e35 to 30791c70c) as upstream profiles (30791c70c^ connection-catalogs.js
 * `profileToUpstream`): `api` from the referenced connection, presets/templates by name, proxy by name, regex preset
 * by key.
 * @param {any} lib
 * @param {(lib: any, type: number) => AsyncIterable<any>} entitiesOf
 * @returns {Promise<Record<string, any>[]>}
 */
export async function formerProfiles(lib, entitiesOf) {
    /** @type {Record<string, any>[]} */
    const out = [];
    for await (const entity of entitiesOf(lib, TYPE.connectionProfile)) {
        if (!entity.values.some((/** @type {any} */ v) => v.field === DEFINED)) continue;
        const { values } = await readEntity(lib, entity);
        /** @type {Record<string, any>} */
        const profile = { id: entity.key, ...values };
        delete profile.connection;
        const connection = await entityOfRef(lib, values.connection);
        const type = connection ? (await readEntity(lib, connection)).values.type : undefined;
        if (typeof type === 'string' && apiOfConnectionType(type)) profile.api = apiOfConnectionType(type);
        for (const field of PROFILE_REFS) {
            const named = await entityOfRef(lib, values[field]);
            if (!named) continue;
            profile[field] = KIND_PREFIXED.includes(field) ? named.key.slice(named.key.indexOf(':') + 1) : named.key;
        }
        out.push(profile);
    }
    return out;
}

/** Upstream profile fields `profileSettings` reads the connection from. */
const PROFILE_CONNECTION = Object.freeze(['api', 'model', 'api-url', 'secret-id']);

/**
 * `profile` with the PROFILE_CONNECTION fields it lacks taken from the upstream profile of its id. A profile entity
 * names its API by its `connection` ref, which b2e31417f's cutover deleted, so `formerProfiles` gives no `api` then.
 * @param {Record<string, any>} profile
 * @param {Record<string, any> | undefined} manager upstream's `connectionManager` (`asideConnectionManager`)
 * @returns {Record<string, any>}
 */
export function withOriginalConnection(profile, manager) {
    const original = (Array.isArray(manager?.profiles) ? manager.profiles : []).find(each => each && each.id === profile.id);
    if (!original) return profile;
    const lacking = PROFILE_CONNECTION.filter(field => profile[field] === undefined && original[field] !== undefined);
    return lacking.length ? { ...profile, ...Object.fromEntries(lacking.map(field => [field, original[field]])) } : profile;
}

/**
 * `TYPE.modelTemplateBinding` entities (until 30791c70c) as upstream's `model_templates_mappings`.
 * @param {any} lib
 * @param {(lib: any, type: number) => AsyncIterable<any>} entitiesOf
 * @returns {Promise<Record<string, Record<string, string>>>}
 */
export async function formerBindings(lib, entitiesOf) {
    /** @type {Record<string, Record<string, string>>} */
    const out = {};
    for await (const entity of entitiesOf(lib, TYPE.modelTemplateBinding)) {
        if (!entity.values.some((/** @type {any} */ v) => v.field === DEFINED)) continue;
        const { values } = await readEntity(lib, entity);
        /** @type {Record<string, string>} */
        const binding = {};
        for (const kind of ['instruct', 'context']) {
            const named = await entityOfRef(lib, values[kind]);
            if (named) binding[kind] = named.key.slice(named.key.indexOf(':') + 1);
        }
        out[entity.key] = binding;
    }
    return out;
}

/**
 * Saved proxies as upstream's `proxies`.
 * @param {any} lib
 * @param {(lib: any, type: number) => AsyncIterable<any>} entitiesOf
 */
export async function proxiesOf(lib, entitiesOf) {
    /** @type {Record<string, any>[]} */
    const out = [];
    for await (const entity of entitiesOf(lib, TYPE.proxy)) {
        if (entity.values.some((/** @type {any} */ v) => v.field === DEFINED)) out.push({ name: entity.key, ...(await readEntity(lib, entity)).values });
    }
    return out;
}

/**
 * Upstream settings set aside in FILES_ASIDE (fe0c05c9b): the settings folder's files by top-level key, else
 * settings.json. Read without `readAllSettings`, which would migrate settings.json into a folder there.
 * @param {string} root user folder
 * @returns {Record<string, any> | undefined}
 */
export function asideSettings(root) {
    const read = (/** @type {string} */ file) => {
        try {
            return JSON.parse(fs.readFileSync(file, 'utf8'));
        } catch {
            return undefined;
        }
    };
    const folder = path.join(root, FILES_ASIDE, 'settings');
    if (fs.existsSync(folder)) {
        /** @type {Record<string, any>} */
        const out = {};
        for (const file of fs.readdirSync(folder).filter(name => name.endsWith('.json'))) {
            const value = read(path.join(folder, file));
            if (value !== undefined) out[file.slice(0, -'.json'.length)] = value;
        }
        return out;
    }
    const file = path.join(root, FILES_ASIDE, 'settings.json');
    const settings = fs.existsSync(file) ? read(file) : undefined;
    return settings && typeof settings === 'object' ? settings : undefined;
}

/**
 * The connection upstream kept for each type it remembered a model or server for (upstream keeps a model per chat
 * completion source and a URL per text completion type), and for the type in use: type, mode, URL and model, as
 * `connectionOfPage` reads them with that type picked. The reverse proxy URL, which every chat completion source
 * shares, is left out.
 * @param {Record<string, any>} settings upstream settings
 * @returns {{ type: string, active: boolean, values: Record<string, unknown> }[]}
 */
export function upstreamConnections(settings) {
    const active = typeOfPickers(settings.main_api, settings.oai_settings?.chat_completion_source, settings.textgenerationwebui_settings?.type);
    const out = [];
    for (const [type, known] of Object.entries(CONNECTION_TYPES)) {
        const modes = /** @type {('chat' | 'text')[]} */ (known.api || known.kobold ? [modeOf(type, undefined)] : [known.chat && 'chat', known.text && 'text'].filter(Boolean));
        for (const mode of modes) {
            const pickers = pickersOf(type, mode, false);
            const page = { ...settings, main_api: pickers.main_api, oai_settings: { ...settings.oai_settings, chat_completion_source: pickers.source }, textgenerationwebui_settings: { ...settings.textgenerationwebui_settings, type: pickers.textType } };
            const read = connectionOfPage(page);
            if (read[CONNECTION_TYPE.name] !== type) continue;
            /** @type {Record<string, unknown>} */
            const values = { [CONNECTION_TYPE.name]: type };
            if (read[CONNECTION_MODE.name] !== undefined) values[CONNECTION_MODE.name] = read[CONNECTION_MODE.name];
            const sharedProxy = mode === 'chat' && known.chat !== 'custom' && known.chat !== 'azure_openai';
            if (!sharedProxy && typeof read[CONNECTION_URL.name] === 'string' && read[CONNECTION_URL.name] !== '') values[CONNECTION_URL.name] = read[CONNECTION_URL.name];
            if (typeof read[CONNECTION_MODEL.name] === 'string' && read[CONNECTION_MODEL.name] !== '') values[CONNECTION_MODEL.name] = read[CONNECTION_MODEL.name];
            const isActive = active?.type === type && (modes.length === 1 || active.mode === mode);
            if (isActive || values[CONNECTION_URL.name] !== undefined || values[CONNECTION_MODEL.name] !== undefined) out.push({ type, active: isActive, values });
        }
    }
    return out;
}

/**
 * Upstream's theme settings as setting values (`sectionStatements`): `power_user`'s, else those of the theme file
 * `power_user.theme` names in FILES_ASIDE. Empty without set-aside settings.
 * @param {string} root user folder
 * @param {Record<string, any> | undefined} [settings] `asideSettings(root)`
 * @returns {Record<string, unknown>}
 */
export function originalTheme(root, settings = asideSettings(root)) {
    const power = settings?.power_user;
    if (!power || typeof power !== 'object') return {};
    /** @type {Record<string, unknown>} */
    let file = {};
    if (typeof power.theme === 'string' && power.theme !== '') {
        // Upstream saves `${sanitize(name)}.json`.
        for (const name of new Set([power.theme, sanitize(power.theme)])) {
            const at = path.join(root, FILES_ASIDE, BUNDLE_FOLDERS.theme, `${name}.json`);
            try {
                const read = JSON.parse(fs.readFileSync(at, 'utf8'));
                if (read && typeof read === 'object') file = read;
                break;
            } catch {
                continue;
            }
        }
    }
    const own = Object.fromEntries(THEME_FIELDS.filter(key => power[key] !== undefined && power[key] !== null).map(key => [key, power[key]]));
    return sectionStatements('theme', { ...file, ...own });
}

/**
 * [r, g, b, a] of an `rgb()`/`rgba()` or `#rgb`/`#rgba`/`#rrggbb`/`#rrggbbaa` color, alpha 0..1; undefined otherwise.
 * @param {unknown} color
 */
function channels(color) {
    if (typeof color !== 'string') return undefined;
    const text = color.trim().toLowerCase();
    const hex = /^#([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/.exec(text)?.[1];
    if (hex) {
        const pairs = hex.length <= 4 ? [...hex].map(c => c + c) : hex.match(/../g) ?? [];
        const [r, g, b, a = 'ff'] = pairs;
        return [r, g, b].map(p => parseInt(p, 16)).concat(parseInt(a, 16) / 255);
    }
    const found = /^rgba?\(([^)]*)\)$/.exec(text);
    if (!found) return undefined;
    const parts = found[1].split(/[\s,/]+/).filter(Boolean).map(part => (part.endsWith('%') ? Number(part.slice(0, -1)) / 100 : Number(part)));
    if (parts.length < 3 || parts.length > 4 || parts.some(n => !Number.isFinite(n))) return undefined;
    return [...parts.slice(0, 3), parts[3] ?? 1];
}

/**
 * Same value: colors by channel (as `sameColor` in power-user.js), numbers and numeric strings by number, else JSON.
 * @param {unknown} a
 * @param {unknown} b
 */
export function sameThemeValue(a, b) {
    const [x, y] = [channels(a), channels(b)];
    if (x && y) return x.every((value, i) => Math.abs(value - y[i]) < (i === 3 ? 0.005 : 0.5));
    const number = (/** @type {unknown} */ v) => (typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN);
    if (Number.isFinite(number(a)) && Number.isFinite(number(b))) return number(a) === number(b);
    return JSON.stringify(a) === JSON.stringify(b);
}

/**
 * Upstream `extension_settings.connectionManager` from FILES_ASIDE (fe0c05c9b): settings folder, else settings.json.
 * @param {string} root user folder
 * @returns {Record<string, any> | undefined}
 */
export function asideConnectionManager(root) {
    const aside = path.join(root, FILES_ASIDE);
    const read = (/** @type {string} */ file) => {
        try {
            return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : undefined;
        } catch {
            return undefined;
        }
    };
    const extensions = read(path.join(aside, 'settings', 'extension_settings.json')) ?? read(path.join(aside, 'settings.json'))?.extension_settings;
    const manager = extensions?.connectionManager;
    return manager && typeof manager === 'object' ? manager : undefined;
}

/**
 * Per-source `TYPE.connection` entities (until b2e31417f) for `ids`, each as an upstream profile stating type, mode,
 * model and server (`profilePresets`), with the reverse proxy separate. Capability connections (Extras, browser
 * speech, translators) have no API and are skipped.
 * @param {any} lib
 * @param {string[]} ids
 * @returns {Promise<{ id: string, type: string, profile: Record<string, any>, proxy: { url: string, password: string } | undefined }[]>}
 */
export async function formerConnections(lib, ids) {
    const out = [];
    for (const id of ids) {
        const entity = await entityOfRef(lib, id);
        if (!entity || !entity.values.some((/** @type {any} */ v) => v.field === DEFINED)) continue;
        const { values } = await readEntity(lib, entity);
        const api = typeof values.type === 'string' ? apiOfConnectionType(values.type) : undefined;
        if (!api) continue;
        const family = String(values.type).split(':')[0];
        const given = (/** @type {string} */ field) => typeof values[field] === 'string' && values[field] !== '';
        out.push({
            id: String(entity.id),
            type: String(values.type),
            profile: {
                id: `connection:${entity.key}`,
                api,
                ...(family === 'openai' ? { mode: 'cc' } : family === 'textgenerationwebui' ? { mode: 'tc' } : {}),
                ...(given('model') ? { model: values.model } : {}),
                ...(given('url') ? { 'api-url': values.url } : {}),
            },
            proxy: given('reverse_proxy') ? { url: String(values.reverse_proxy), password: given('proxy_password') ? String(values.proxy_password) : '' } : undefined,
        });
    }
    return out;
}
