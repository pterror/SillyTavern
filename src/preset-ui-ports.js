import sanitize from 'sanitize-filename';
import { listBundles, writeBundle, renameBundle, deleteBundle } from './bundle-store.js';
import { bundleFolder } from './bundle-files.js';
import { settingsDocumentOf } from './settings-documents.js';
import { getDefaultPresets, getDefaultPresetFile } from './endpoints/content-manager.js';
import { settingsToUpdate } from '../public/scripts/chat-completion-defaults.js';
import { CONTEXT_TEMPLATE_POWER_USER_KEYS, PRESET_EXCLUDED_KEYS, TEXT_PRESET_LENGTH_KEYS, presetLengthKeys } from '../public/scripts/preset-file-keys.js';
import { CONTEXT_PROMPT_KEYS, contextControls, instructControls, migrateInstructModeSettings } from '../public/scripts/formatting-template-fields.js';
import { getAtPath, seedKeyHashes } from '../public/scripts/hash-utils.js';
import { pageSettings } from './settings-hash.js';
import { settingsContextOf, settingsWriteContextOf } from './settings-reads.js';
import { DEFAULT_REASONING_SETTINGS } from '../public/scripts/reasoning-defaults.js';
import { CONNECTION, SECTIONS, holdsSection, inSection } from './settings-model/presets.js';
import { CONNECTION_PROFILE } from './settings-model/settings-compat.js';
import { pagePathsOf } from '../public/scripts/setting-schemas.js';
import { SERVER_URLS, connectionIdOf } from '../public/scripts/connection-settings.js';
import { changed, singleOf, singlesOf } from './settings-cascade.js';

const fields = {
    kobold: ['kai_settings', 'preset_settings'],
    novel: ['nai_settings', 'preset_settings_novel'],
    openai: ['oai_settings', 'preset_settings_openai'],
    textgenerationwebui: ['textgenerationwebui_settings', 'preset'],
    sysprompt: ['power_user.sysprompt', 'name'],
    context: ['power_user.context', 'preset'],
    instruct: ['power_user.instruct', 'preset'],
    reasoning: ['power_user.reasoning', 'name'],
};

const isTemplate = family => ['sysprompt', 'context', 'instruct', 'reasoning'].includes(family);
const bundleGroup = family => family === 'connection' ? CONNECTION : `${isTemplate(family) ? 'template' : 'preset'}.${family}`;

/**
 * The writes that apply one template: its name, and each value it gives, at the setting it gives it to.
 * @param {string} family
 * @param {string} name
 * @param {Record<string, any> | undefined} data
 * @returns {[string, unknown][]}
 */
function templateWrites(family, name, data) {
    const [object, key] = fields[family];
    /** @type {[string, unknown][]} */
    const writes = [[`${object}.${key}`, name]];
    if (!data) return writes;
    const set = (/** @type {string} */ field, /** @type {unknown} */ value) => writes.push([`${object}.${field}`, value]);
    const preset = structuredClone(data);
    if (family === 'instruct') {
        migrateInstructModeSettings(preset);
        for (const { property } of instructControls) {
            if (PRESET_EXCLUDED_KEYS.includes(property)) continue;
            if (preset[property] !== undefined) set(property, preset[property]);
        }
        set('enabled', true);
    } else if (family === 'context') {
        for (const key of CONTEXT_PROMPT_KEYS) set(key, preset[key] ?? []);
        for (const { property, defaultValue, isGlobalSetting } of contextControls) {
            const value = preset[property] ?? defaultValue;
            if (value === undefined) continue;
            if (isGlobalSetting) writes.push([`power_user.${property}`, value]);
            else set(property, value);
        }
    } else if (family === 'reasoning') {
        for (const field of ['prefix', 'suffix', 'separator']) set(field, preset[field] ?? '');
    } else {
        set('content', preset.content || '');
        set('post_history', preset.post_history || '');
        set('enabled', true);
    }
    set('extensions', preset.extensions ?? {});
    return writes;
}

/**
 * The writes that apply one generation preset.
 * @param {string} family
 * @param {string} name
 * @param {Record<string, any> | undefined} preset
 * @returns {[string, unknown][]}
 */
function presetWrites(family, name, preset) {
    const [object, key] = fields[family];
    /** @type {[string, unknown][]} */
    const writes = [];
    if (preset && family === 'openai') {
        for (const [presetKey, [, settingsKey]] of Object.entries(settingsToUpdate)) {
            if (Object.hasOwn(preset, presetKey)) writes.push([`${object}.${settingsKey}`, preset[presetKey]]);
        }
    } else if (preset) {
        for (const [field, value] of Object.entries(preset)) writes.push([`${object}.${field}`, value]);
        for (const [presetKey, setting] of Object.entries(presetLengthKeys(`preset.${family}`, preset))) {
            if (typeof preset[presetKey] === 'number') writes.push([setting, preset[presetKey]]);
        }
    }
    writes.push([`${object}.${key}`, name]);
    return writes;
}

/**
 * The writes of a selection as they land in `range`. Choosing or reloading a preset discards the statements of its
 * section's settings at the level it is chosen at, so its values show: at the user level its values are written over
 * them, at a place or a preset they are taken back there. The other values it sets are written like any setting.
 * @param {import('./settings-documents.js').OpenSettingsDocument} document
 * @param {import('./settings-document.js').WriteContext} context
 * @param {{ from: string, to: string }} range
 * @param {[string, unknown][]} writes
 * @returns {Promise<[string, unknown][]>}
 */
async function landed(document, context, range, writes) {
    const routes = await Promise.all(writes.map(([path]) => document.route(context, range, path)));
    return writes.flatMap(([path, value], index) => {
        const route = routes[index];
        const ofSection = (route.to === 'place' || route.to === 'preset') && route.unit.kind === 'field' && SECTIONS.some(section => inSection(section, route.unit.field));
        return [[path, ofSection ? undefined : value]];
    });
}

/**
 * The setting a path of the connection holds: a backend's server is `connection/text/url`, the backend in use's.
 * @param {string} path
 * @returns {string | undefined}
 */
const connectionAt = path => connectionIdOf(path) ?? (path.startsWith(`${SERVER_URLS}.`) ? 'connection/text/url' : undefined);

/**
 * The connection settings among settings, by their paths.
 * @param {Record<string, any>} settings
 * @returns {Record<string, unknown>}
 */
function connectionIn(settings) {
    /** @type {Record<string, unknown>} */
    const found = {};
    const visit = (/** @type {unknown} */ value, /** @type {string} */ path, /** @type {number} */ depth) => {
        if (path !== '' && connectionAt(path) !== undefined) found[path] = value;
        else if (depth < 3 && value && typeof value === 'object' && !Array.isArray(value)) {
            for (const [key, inner] of Object.entries(value)) visit(inner, path === '' ? key : `${path}.${key}`, depth + 1);
        }
    };
    visit(settings, '', 0);
    return found;
}

/** @param {import('@st/presets/server').Scope} scope */
const contextOf = ({ owner }) => ({
    avatar: owner && 'avatar' in owner ? owner.avatar : null,
    groupId: owner && 'group' in owner ? owner.group : null,
});

/** @param {import('@st/presets/server').Scope} scope */
const writeContextOf = scope => settingsWriteContextOf(scope, scope.owner);

/**
 * The settings as they resolve for the scope's tab, within its range.
 * @param {import('@st/presets/server').Scope} scope
 */
const settingsIn = async scope => documentOf(scope.user).view(await settingsContextOf(/** @type {any} */ (scope.user.directories), { ...contextOf(scope), tab: scope }), scope.range).settings;

/** @param {import('@st/server-ui').User} user */
function documentOf(user) {
    const document = settingsDocumentOf(user.directories);
    if (!document) throw new Error('The settings are not open.');
    return document;
}

/** @type {Omit<import('@st/presets/server').Ports, 'scopeOf'>} */
export const presetPorts = {
    // The key hashes of the settings the page holds (`/api/settings/get`), which are the user's.
    async settingsHashes(scope) {
        const settings = /** @type {Record<string, any>} */ (pageSettings(documentOf(scope.user).settingsFor({})));
        /** @type {Record<string, number>} */
        const hashes = {};
        for (const [object] of Object.values(fields)) seedKeyHashes(hashes, getAtPath(settings, object), object);
        for (const key of CONTEXT_TEMPLATE_POWER_USER_KEYS) seedKeyHashes(hashes, settings.power_user?.[key], `power_user.${key}`);
        seedKeyHashes(hashes, settings.power_user?.preset_order, 'power_user.preset_order');
        // As the range resolves them: a save's conflicts are found against the settings of its range.
        for (const [path, value] of Object.entries(connectionIn(await settingsIn(scope)))) seedKeyHashes(hashes, value, path);
        return hashes;
    },
    connection: async scope => structuredClone(connectionIn(await settingsIn(scope))),
    async list(scope, family) {
        const { user } = scope;
        const settings = await settingsIn(scope);
        const order = settings.power_user?.preset_order?.[family] ?? [];
        const rows = await listBundles(/** @type {any} */ (user.directories), bundleGroup(family), { order: 'locale' });
        const rank = new Map(order.map((/** @type {string} */ name, /** @type {number} */ index) => [name, index]));
        rows.sort((a, b) => (rank.get(a.name) ?? Infinity) - (rank.get(b.name) ?? Infinity));
        if (family === 'connection') {
            const selected = settings[CONNECTION_PROFILE];
            return { selected: typeof selected === 'string' ? selected : '', presets: rows.map(({ name, file }) => ({ name, data: file })) };
        }
        const [object, key] = fields[family];
        const stored = getAtPath(settings, object);
        const current = family === 'reasoning' ? { ...DEFAULT_REASONING_SETTINGS, ...stored } : stored;
        return {
            selected: current?.[key] ?? (family === 'kobold' ? 'gui' : ''),
            presets: rows.map(({ name, file }) => ({ name, data: isTemplate(family) ? { ...file, name } : file })),
            ...(isTemplate(family) ? { current: {
                ...structuredClone(current ?? {}),
                ...(family === 'context' ? Object.fromEntries(CONTEXT_TEMPLATE_POWER_USER_KEYS.map(key => [key, settings.power_user?.[key]])) : {}),
            } } : {}),
            ...(family === 'sysprompt' ? { enabled: Boolean(current?.enabled) } : {}),
        };
    },
    async select(scope, family, name) {
        if (family === 'connection') return selectProfile(scope, name);
        const preset = (await presetPorts.list(scope, family)).presets.find(p => p.name === name)?.data;
        const writes = isTemplate(family) ? templateWrites(family, name, preset) : presetWrites(family, name, preset);
        const context = writeContextOf(scope);
        const document = documentOf(scope.user);
        return document.writeAll(context, scope.range, await landed(document, context, scope.range, writes));
    },
    async current(scope, family) {
        const settings = await settingsIn(scope);
        if (family === 'connection') return connectionFile(settings);
        const [object] = fields[family];
        if (family === 'openai') {
            return Object.fromEntries(Object.entries(settingsToUpdate).map(([key, [, setting]]) => [key, structuredClone(settings[object]?.[setting])]));
        }
        const stored = getAtPath(settings, object);
        const data = structuredClone(family === 'reasoning' ? { ...DEFAULT_REASONING_SETTINGS, ...stored } : stored ?? {});
        for (const key of PRESET_EXCLUDED_KEYS) delete data[key];
        if (isTemplate(family)) {
            const catalog = await presetPorts.list(scope, family);
            const saved = catalog.presets.find(preset => preset.name === catalog.selected)?.data ?? {};
            const merged = { ...saved, ...data };
            if (family === 'context') {
                for (const key of CONTEXT_TEMPLATE_POWER_USER_KEYS) merged[key] = settings.power_user?.[key];
            }
            for (const key of PRESET_EXCLUDED_KEYS) delete merged[key];
            return merged;
        }
        for (const [key, setting] of Object.entries(TEXT_PRESET_LENGTH_KEYS)) data[key] = settings[setting];
        return data;
    },
    async save(user, family, { name, data }) {
        if (sanitize(name) !== name) return null;
        /** @type {string[]} */
        const warnings = [];
        const saved = await writeBundle(/** @type {any} */ (user.directories), bundleGroup(family), name, isTemplate(family) ? { ...data, name } : data, warnings);
        return saved ? { name: saved, warnings } : null;
    },
    async rename(user, family, name, to) {
        const result = await renameBundle(/** @type {any} */ (user.directories), bundleGroup(family), name, to);
        return result === 'renamed' ? sanitize(to) : null;
    },
    remove: (user, family, name) => deleteBundle(/** @type {any} */ (user.directories), bundleGroup(family), name),
    async defaults(user, family, name) {
        if (family === 'connection') return null;
        const directories = /** @type {any} */ (user.directories);
        const folder = bundleFolder(directories, bundleGroup(family));
        const preset = getDefaultPresets(directories).find(preset => preset.folder === folder && preset.name === name);
        return preset ? getDefaultPresetFile(preset.filename) ?? null : null;
    },
    async order(scope, family, names) {
        const order = (await settingsIn(scope)).power_user?.preset_order ?? {};
        return documentOf(scope.user).writeAt(writeContextOf(scope), scope.range, 'power_user.preset_order', { ...order, [family]: names });
    },
    async all(scope) {
        const document = documentOf(scope.user);
        const on = new Set(await document.switchedOn(writeContextOf(scope)));
        return document.presets()
            .map(preset => ({ name: preset.name, settings: structuredClone(singlesOf(preset)), on: on.has(preset.key) }))
            .sort((a, b) => a.name.localeCompare(b.name));
    },
    async create(scope, name, from) {
        const document = documentOf(scope.user);
        const statements = from === null ? [] : await document.statementsAt(writeContextOf(scope), from);
        if (statements === null) return 'The tab has no such level.';
        await document.writePresets({ put: [{ key: crypto.randomUUID(), name, statements }] });
        return null;
    },
    async renamePreset(user, name, to) {
        const document = documentOf(user);
        const preset = document.presets().find(p => p.name === name);
        if (!preset) return 'The preset no longer exists.';
        if (to !== name && document.presets().some(p => p.name === to)) return 'A preset with that name already exists.';
        await document.writePresets({ put: [{ ...preset, name: to }] });
        return null;
    },
    async removePreset(user, name) {
        const document = documentOf(user);
        const preset = document.presets().find(p => p.name === name);
        if (!preset) return 'The preset no longer exists.';
        await document.writePresets({ delete: [preset.key] });
        return null;
    },
    async putPreset(user, name, settings) {
        const document = documentOf(user);
        const preset = document.presets().find(p => p.name === name);
        // The settings are the values the preset states each alone; its other statements stay.
        const others = (preset?.statements ?? []).filter(statement => singleOf(statement) === undefined);
        await document.writePresets({ put: [{ key: preset?.key ?? crypto.randomUUID(), name, statements: changed(others, { set: structuredClone(settings) }) }] });
        return null;
    },
    async switchPreset(scope, name, on) {
        const document = documentOf(scope.user);
        const preset = document.presets().find(p => p.name === name);
        if (!preset) return 'The preset no longer exists.';
        return document.switchAt(writeContextOf(scope), scope.range, preset.key, on);
    },
};

/**
 * Picks a profile as a section's preset is picked: what it states is written at the user level, where it then is no
 * statement of the user's, and taken back at a place or a preset.
 * @param {import('@st/presets/server').Scope} scope
 * @param {string} name '' for none
 * @returns {Promise<string | null>}
 */
async function selectProfile(scope, name) {
    const document = documentOf(scope.user);
    const profile = document.presets().find(p => p.name === name && holdsSection(CONNECTION, singlesOf(p)));
    if (name !== '' && !profile) return 'The profile no longer exists.';
    /** @type {[string, unknown][]} */
    const states = Object.entries(profile ? singlesOf(profile) : {}).flatMap(([id, value]) => pagePathsOf(id).map(path => /** @type {[string, unknown]} */ ([path, value])));
    const context = writeContextOf(scope);
    const routes = await Promise.all(states.map(([path]) => document.route(context, scope.range, path)));
    return document.writeAll(context, scope.range, [
        [CONNECTION_PROFILE, name],
        ...states.map(([path, value], index) => /** @type {[string, unknown]} */ ([path, routes[index].to === 'user' ? value : undefined])),
    ]);
}

// The settings of the API in use a profile saved now holds, by the API (`main_api`), besides the secret.
const API_SETTINGS = Object.freeze({
    openai: ['connection/chat/', 'connection/proxy/'], textgenerationwebui: ['connection/text/'], kobold: ['connection/kobold/'],
    novel: ['connection/novel/'], koboldhorde: ['connection/horde/'],
});

/**
 * The connection in use as a profile's file: its settings named without `connection/`, of the API in use and, of its
 * source or backend, only that one's.
 * @param {Record<string, any>} settings as the range resolves them
 * @returns {Record<string, unknown>}
 */
function connectionFile(settings) {
    const api = settings.main_api;
    const source = api === 'openai' ? settings.oai_settings?.chat_completion_source : settings.textgenerationwebui_settings?.type;
    /** @type {Record<string, unknown>} */
    const file = {};
    for (const [path, value] of Object.entries(connectionIn(settings))) {
        const id = /** @type {string} */ (connectionAt(path));
        const parts = id.split('/');
        const ofApi = id === 'connection/api' || id === 'connection/secret' || (API_SETTINGS[api] ?? []).some((/** @type {string} */ prefix) => id.startsWith(prefix));
        // `connection/<chat|text>/<source>/<key>`: one source's; `connection/<chat|text>/<key>`: the family's.
        const ofSource = !['chat', 'text'].includes(parts[1]) || parts.length === 3 || parts[2] === source;
        if (ofApi && ofSource) file[id.slice('connection/'.length)] = structuredClone(value);
    }
    return file;
}
