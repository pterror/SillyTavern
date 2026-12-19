// The presets, templates and themes a store kept before presets (54a149325), and the choices of them, for
// convert-settings-statements.mjs and restore-theme-choices.mjs. Each was an entity of its own (`FORMER_TYPES`): a
// sampler preset `<api>:<name>` with its prompts, prompt orders and logit bias as part entities, a template
// `<kind>:<name>` and a theme `<name>` holding their files. A level chose one by the entity's id (`b:<section>` at the
// user, an owner's `bundles`) or by its key (a tab's, device's or world's `bundles`, a chat's `bundle:<section>`).
// The connection profiles, the user's connection per source and the bindings of templates to models were entities too.
import fs from 'node:fs';
import path from 'node:path';

import { TYPE } from '../src/library-codes.js';
import { itemField } from '../src/entity-values.js';
import { singlesOf } from '../src/settings-cascade.js';
import { SECTION_LABELS, holdsSection, presetsFromFiles } from '../src/settings-model/presets.js';
import { BUNDLE_FOLDERS } from '../src/bundle-files.js';
import { FILES_ASIDE } from '../src/settings-store.js';
import { apiOfConnectionType } from '../src/settings-model/connection-catalogs.js';

export const FORMER_TYPES = Object.freeze([TYPE.samplerPreset, TYPE.template, TYPE.theme]);

/** A user's choice of a section's preset, before presets. */
export const CHOICE = 'b:';
/** A chat's choice of a section's preset, before presets. */
export const CHAT_CHOICE = 'bundle:';

const DEFINED = 'model:defined';
const EMPTY_LIST = 'list:';
/** A sampler preset's lists of part entities, and the lists of values each kind held as JSON texts. */
const PART_LISTS = Object.freeze({ bias: 4, prompts: 5, orders: 6 });
const SCALAR_LISTS = Object.freeze({
    openai: [],
    textgenerationwebui: ['sampler_order', 'samplers', 'sampler_priority', 'samplers_priorities'],
    novel: ['order'],
    kobold: ['sampler_order'],
});
/** A sampler preset's field naming its connection entity: the connection, which a preset no longer holds. */
const CONNECTION_REF = 'connection';

/**
 * @typedef {{ section: string, name: string, file: Record<string, unknown> }} FormerRecord
 * @typedef {{ values: Record<string, unknown>, lists: Record<number, any[]> }} Read
 */

/**
 * An entity as the store held it then: its values, and its lists, each part entity read the same way.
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
 * A part's record in its preset's file: the part's id was its key after the preset's.
 * @param {{ key: string, values: Record<string, unknown> }} part
 * @param {string} holder the preset's key
 * @param {string} idField
 */
function partRecord(part, holder, idField) {
    if (Object.hasOwn(part.values, idField) || part.key.startsWith(`${holder}:#`)) return { ...part.values };
    return { [idField]: part.key.slice(holder.length + 1), ...part.values };
}

/**
 * A sampler preset's file, as upstream's preset files are, from its entity (54a149325^'s `presetToUpstream`); its
 * connection, kept apart then, is left out.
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
 * The store's former records, by the ids and the keys a choice named them by. With the user's folder, a file set aside
 * of which the store holds no record (`asideRecords`) is one too, by its key and by the id of the entity a choice named
 * it by where the store holds one without its values.
 * @param {any} lib
 * @param {(lib: any, type: number) => AsyncIterable<any>} entitiesOf
 * @param {string} [root] the user's folder
 */
export async function formerRecords(lib, entitiesOf, root) {
    /** @type {Map<string, FormerRecord>} */
    const byId = new Map();
    /** @type {Map<string, FormerRecord>} */
    const byKey = new Map();
    /** @type {Map<string, string>} the ids of the entities without values, by section and key */
    const undefinedIds = new Map();
    /** @type {Map<string, string>} every entity's name, by its id */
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
        /** Every record, in the order of `FORMER_TYPES` and then of the entities' keys; then the files set aside. */
        all: [...stored, ...aside],
        /**
         * The name a choice's ref names: its entity's, where it is an id.
         * @param {unknown} ref
         */
        nameOf: ref => nameById.get(String(ref)) ?? String(ref),
        /**
         * The record a choice of a section names, by its entity's id or key.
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
 * The preset a former choice chose: the one made of the record's file before (its key is the file's), else the
 * section's preset with the record's name (as it is, or told apart by the section's label), else one made of the
 * record's file as an import of that file makes it.
 * @param {FormerRecord} record
 * @param {{ names: Map<string, string>, presets: Map<string, any[]>, taken: Set<string>, newKey: (hint: string) => string, biasKeyOf?: (name: string) => string | undefined }} into
 *   the presets there are: their keys by name and lists by key, and the names taken, all three added to; the key of the
 *   logit bias preset a chat completion file's choice of a list names (`presetsFromFiles`)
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
 * The preset of a section's file of a name, as a reference to it names it: the one made of the file (`presetsFromFiles`
 * keys it by the file's section and name), else the one with the name, as it is or told apart by the section's label,
 * that holds the section.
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

/** The kind of entity of each section's former records, and its key, from a file's name (54a149325^ `bundleEntityOf`). */
const ENTITY_OF_SECTION = Object.freeze({
    preset: (/** @type {string} */ kind, /** @type {string} */ name) => ({ type: TYPE.samplerPreset, key: `${kind}:${name}` }),
    template: (/** @type {string} */ kind, /** @type {string} */ name) => ({ type: TYPE.template, key: `${kind}:${name}` }),
    theme: (/** @type {string} */ _kind, /** @type {string} */ name) => ({ type: TYPE.theme, key: name }),
});

/**
 * The files the app set aside on making the store's former records of them (fe0c05c9b to 54a149325), of which the
 * store holds no record: each section's, as a record. A file set aside again under its name was given a suffix; those
 * are left out, the record of the name being the store's.
 * @param {any} lib
 * @param {string} root the user's folder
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

/** The connection profiles' fields naming another former entity (54a149325^ refs.js), by the entity's id. */
const PROFILE_REFS = Object.freeze(['preset', 'instruct', 'context', 'sysprompt', 'reasoning-template', 'proxy', 'regex-preset']);
/** The fields naming a preset or template by `<kind>:<name>`, which upstream's profile named by the name alone. */
const KIND_PREFIXED = Object.freeze(['preset', 'instruct', 'context', 'sysprompt', 'reasoning-template']);

/**
 * The key of the entity a former ref names: refs were stored as the entity's id.
 * @param {any} lib
 * @param {unknown} ref
 * @returns {Promise<any>} the entity; undefined where there is none
 */
async function entityOfRef(lib, ref) {
    if (typeof ref !== 'string' || !/^\d+$/.test(ref)) return undefined;
    const [entity] = await lib.entities([BigInt(ref)]);
    return entity ?? undefined;
}

/**
 * The connection profiles the store kept as entities (b21a31e35 to 30791c70c), each as upstream's profile
 * (30791c70c^ connection-catalogs.js `profileToUpstream`): its API from the connection entity it named, the presets and
 * templates by their names, the proxy by its name and the regex preset by its id.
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

/**
 * The templates the store bound to models (`TYPE.modelTemplateBinding`, until 30791c70c), as upstream's
 * `model_templates_mappings`.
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
 * The saved proxies, as upstream's `proxies`.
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
 * Upstream's connection manager settings the app set aside on making the store (fe0c05c9b), from the settings folder
 * or the single settings file.
 * @param {string} root the user's folder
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
 * The connections the user kept per source (`TYPE.connection`, until b2e31417f), of those the ids given name, each as
 * the upstream profile that would state its type, mode, model and server (`profilePresets`), with its reverse proxy
 * apart. A capability's connection (Extras, a browser's speech, a translator), which names no API, is left out.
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
