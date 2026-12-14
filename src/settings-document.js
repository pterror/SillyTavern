import fs from 'node:fs';
import path from 'node:path';

import { setSettingsDocument, settingsDocumentOf } from './settings-documents.js';
import { FILES_ASIDE, legacySettingsPath, readAllSettings, settingsDirPath } from './settings-store.js';
import { userStore } from './user-stores.js';
import { TYPE } from './library-codes.js';
import { SECRET_KEYS, readSecret, writeSecret } from './endpoints/secrets.js';
import { BUNDLE_FOLDERS, bundleFilesOf, bundleFolder, listBundleFiles } from './bundle-files.js';
import { assemble, bundleRef, catalogOf, importUpstream, selectedBundles, unitOfPath } from './settings-model/settings-compat.js';
import { editField, resolveField } from './settings-cascade.js';
import { getAtPath, setAtPath } from '../public/scripts/hash-utils.js';
import { writeBundle } from './bundle-store.js';
import { bundleDraftOf, bundleDraftsFromFiles, bundleEntityOf, bundleFileFromStore, statedBundleFiles } from './settings-model/bundle-import.js';
import { readDraft, writeDrafts } from './settings-model/model-store.js';
import { readUserModel, withChosen, writeUserModel } from './settings-model/user-store.js';
import { CHOICE, readChoices, takeUpstreamLastOpened } from './settings-model/book-choices.js';
import { saveUpstreamCharLore, importUpstreamWorlds, upstreamImportPending } from './upstream-import.js';
import { userConnections } from './settings-model/settings-compat.js';
import { keyOf } from './settings-model/keys.js';
import { serverDirectory } from './server-directory.js';
import { withinAllowed } from '@st/settings/model-limits';
import { SERVER_OWNED_PATHS } from './settings-hash.js';
import { LIMITS } from '@st/settings/protocol';
import { presetLengthKeys } from '../public/scripts/preset-file-keys.js';
import { modelListOf, modelListsVersion } from './model-lists.js';
import { placesFor, writePlace } from './settings-places.js';
import { reading } from '../engine/reads.js';


/** @type {Map<string, Promise<void>>} */
const opening = new Map();

/**
 * A resolved setting as a reader is told it: its value and where it came from.
 * @param {import('./settings-cascade.js').Resolution} r
 * @returns {import('./settings-documents.js').Answer}
 */
function answerOf(r) {
    return {
        value: r.value,
        level: r.level,
        from: r.from,
        ...(r.place === undefined ? {} : { place: r.place }),
        ...(r.bundle === undefined ? {} : { bundle: r.bundle }),
        ...(r.order.cycle ? { cycle: r.order.cycle.map(step => step.order) } : {}),
    };
}

/**
 * What a view is read for: the places read for it (`placesOf`), or only its character and group.
 * @typedef {{ avatar?: string | null, groupId?: string | null, places?: import('./settings-cascade.js').Place[] }} SettingsView
 */

export const LEVEL_POSITIONS = Object.freeze(['default', 'preset', 'user', 'group', 'character']);

const FULL_RANGE = Object.freeze({ from: 'default', to: 'character' });

const BOOK_CHOICE_PATHS = Object.freeze(['world_info_settings', 'power_user.persona_data']);

/**
 * @param {{ from: string, to: string }} range
 */
function levelsIn(range) {
    const from = LEVEL_POSITIONS.indexOf(range.from);
    const to = LEVEL_POSITIONS.indexOf(range.to);
    if (from === -1 || to === -1 || from > to) throw new Error(`no level range ${range.from}..${range.to}`);
    return LEVEL_POSITIONS.slice(from, to + 1);
}

/**
 * Where a write goes. `level`: stated at a character's or group's place; `group` is the bundle group holding the
 * field, if any. `preset`: into the file of the bundle of `group` the user selects. `none`: nowhere, for the reason
 * given.
 * @typedef {{ to: 'level', owner: string, unit: any, group: string | null }
 *   | { to: 'preset', group: string, field: string }
 *   | { to: 'user' }
 *   | { to: 'none', why: string }} Route
 */

/**
 * Where a write of `path` in `range` goes: to the range's top level. A field or a bundle's selection is stated at the
 * character's or the chat's group's place, or at the user's; at the preset level a field goes into the selected
 * bundle of the group holding it, and a selection is the user's. What the user's model alone holds (connections,
 * extension settings and the like) is read at every range, and is written at the user's place at every level but
 * the defaults. A level the context has no place at takes nothing.
 * @param {{ avatar?: string | null, groupId?: string | null }} context
 * @param {{ from: string, to: string }} range
 * @param {string} path
 * @param {(field: string) => string | null} groupOf the bundle group holding a field
 * @returns {Route}
 */
function routeOf(context, range, path, groupOf) {
    const unit = unitOfPath(path.split('.'));
    const top = levelsIn(range).at(-1);
    if (top === 'default') return { to: 'none', why: 'Defaults can’t be changed.' };
    if (unit.kind !== 'field' && unit.kind !== 'selection') return { to: 'user' };
    const group = unit.kind === 'field' ? groupOf(unit.field) : unit.group;
    if (top === 'character') {
        return context.avatar ? { to: 'level', owner: `character:${context.avatar}`, unit, group } : { to: 'none', why: 'The character level needs a character’s chat open.' };
    }
    if (top === 'group') {
        return context.groupId ? { to: 'level', owner: `group:${context.groupId}`, unit, group } : { to: 'none', why: 'The group level needs a group chat open.' };
    }
    if (top === 'preset' && unit.kind === 'field') {
        return group === null ? { to: 'none', why: `No preset holds ${path}.` } : { to: 'preset', group, field: unit.field };
    }
    return { to: 'user' };
}

/**
 * @param {import('./users.js').UserDirectoryList} directories
 */
function filesAside(directories) {
    return path.join(directories.root, FILES_ASIDE);
}

/**
 * @param {import('./users.js').UserDirectoryList} directories
 */
export function settingsAreModels(directories) {
    return fs.existsSync(filesAside(directories));
}

/**
 * @param {import('./users.js').UserDirectoryList} directories
 * @param {string} handle
 * @returns {Promise<void>}
 */
export function openSettingsDocument(directories, handle) {
    if (settingsDocumentOf(directories)) return Promise.resolve();
    const key = path.resolve(directories.root);
    let found = opening.get(key);
    if (!found) {
        found = open(directories, handle).finally(() => opening.delete(key));
        opening.set(key, found);
    }
    return found;
}

/**
 * @param {import('./library-engine.js').LibraryEngine} lib
 * @param {Record<string, any>} settings
 * @param {import('./settings-model/entity-draft.js').EntityDraft[]} connections
 * @returns {Promise<import('./settings-model/settings-compat.js').BundleFiles>}
 */
/**
 * @param {string} group
 * @param {Record<string, unknown>} file
 */
function ownedFieldsOf(group, file) {
    const lengths = group.startsWith('preset.') && group !== 'preset.openai' ? presetLengthKeys(group, file) : {};
    const object = PRESET_OBJECTS[group];
    return SERVER_OWNED_PATHS.flatMap(path => {
        const unit = unitOfPath(path.split('.'));
        if (unit.kind !== 'field') return [];
        const length = Object.entries(lengths).find(([, setting]) => setting === path)?.[0];
        const key = unit.field.startsWith(`${group}/`) ? unit.field.slice(group.length + 1)
            : length ?? (object !== undefined && path.startsWith(`${object}.`) ? path.slice(object.length + 1) : undefined);
        return key !== undefined && Object.hasOwn(file, key) ? [{ path, key, field: unit.field }] : [];
    });
}

const PRESET_OBJECTS = Object.freeze({ 'preset.kobold': 'kai_settings', 'preset.novel': 'nai_settings' });

async function bundlesOf(lib, settings, connections) {
    /** @type {Map<string, Record<string, unknown> | undefined>} */
    const files = new Map();
    for (const { group, name } of selectedBundles(settings)) {
        files.set(`${group}\u0000${name}`, await bundleFileFromStore(lib, group, name, connections));
    }
    return (group, name) => files.get(`${group}\u0000${name}`);
}

/**
 * @param {import('./users.js').UserDirectoryList} directories
 * @param {string} handle
 */
async function open(directories, handle) {
    const store = await userStore(directories, handle);
    const { lib } = store;
    const newKey = (/** @type {string} */ hint) => keyOf(handle, hint);
    let model = await readUserModel(lib, handle);
    if (model?.choicesByName) {
        const written = await writeUserModel(lib, handle, model);
        for (const warning of [...model.warnings, ...written.warnings]) console.warn(`[settings] ${handle}: ${warning}`);
        model = await readUserModel(lib, handle);
    }
    if (!model) {
        const upstream = fs.existsSync(settingsDirPath(directories)) || fs.existsSync(legacySettingsPath(directories))
            ? readAllSettings(directories)
            : JSON.parse(fs.readFileSync(path.join(serverDirectory, 'default/content/settings.json'), 'utf8'));
        if (await upstreamImportPending(lib)) {
            await importUpstreamWorlds(store, directories);
            await saveUpstreamCharLore(lib, upstream);
        }
        await lib.tags.importSettingsTags(directories);
        const made = importUpstream(upstream, { bundles: bundleFilesOf(directories), newKey });
        const imported = bundleDraftsFromFiles(directories, made.entities.filter(e => e.type === TYPE.connection), newKey);
        made.entities.push(...imported.connections);
        for (const { connection, value } of made.secrets) {
            const entity = made.entities.find(e => e.key === connection);
            if (entity) entity.values.secret = writeSecret(directories, SECRET_KEYS.EXTRAS, value);
        }
        const written = await writeUserModel(lib, handle, made, { bundles: imported.bundles });
        for (const warning of [...made.warnings, ...imported.warnings, ...written.warnings]) console.warn(`[settings] ${handle}: ${warning}`);
        await takeUpstreamLastOpened(lib, handle, upstream);
        model = await readUserModel(lib, handle);
        if (!model) throw new Error(`the settings of ${handle} weren't there after their conversion`);
    }
    /** @type {import('./settings-model/entity-draft.js').EntityDraft[]} */
    const arrived = [];
    for (const group of Object.keys(BUNDLE_FOLDERS)) {
        for (const { name, file } of listBundleFiles(directories, group, { skipped: () => {} })) {
            const entity = bundleEntityOf(group, name);
            if (!entity || await readDraft(lib, entity.type, entity.key)) continue;
            const made = bundleDraftOf(group, name, file, [...userConnections(model), ...arrived.filter(d => d.type === TYPE.connection)], newKey);
            if (made) arrived.push(...made.drafts);
        }
    }
    if (arrived.length) await writeDrafts(lib, arrived);
    for (const [group, key] of Object.entries(BUNDLE_FOLDERS)) {
        const folder = bundleFolder(directories, group);
        if (!folder || !fs.existsSync(folder)) continue;
        const aside = path.join(filesAside(directories), key);
        for (const file of fs.readdirSync(folder)) {
            fs.mkdirSync(aside, { recursive: true });
            const to = path.join(aside, file);
            fs.renameSync(path.join(folder, file), fs.existsSync(to) ? `${to}.${Date.now()}` : to);
        }
    }

    fs.mkdirSync(filesAside(directories), { recursive: true });
    for (const [from, name] of [[settingsDirPath(directories), 'settings'], [legacySettingsPath(directories), 'settings.json']]) {
        if (!fs.existsSync(from)) continue;
        const to = path.join(filesAside(directories), name);
        fs.renameSync(from, fs.existsSync(to) ? `${to}.${Date.now()}` : to);
    }
    /** @type {import('./settings-model/settings-compat.js').UserModel} */
    let current = model;
    const extrasKey = () => readSecret(directories, SECRET_KEYS.EXTRAS) ?? undefined;

    /** @type {Map<string, Record<string, unknown> | undefined>} */
    let levelBundles = new Map();
    /**
     * @param {Map<string, Record<string, unknown> | undefined>} into
     * @param {Iterable<{ bundles?: Record<string, string> }>} places
     */
    const loadBundlesOf = async (into, places) => {
        for (const place of places) {
            for (const [group, ref] of Object.entries(place.bundles ?? {})) {
                const name = group === 'theme' ? ref : ref.slice(ref.indexOf(':') + 1);
                const key = `${group}\u0000${name}`;
                if (!into.has(key)) into.set(key, await bundleFileFromStore(lib, group, name, userConnections(current)));
            }
        }
    };
    const loadLevelBundles = async () => {
        /** @type {Map<string, Record<string, unknown> | undefined>} */
        const loaded = new Map();
        await loadBundlesOf(loaded, Object.values(current.statements.levels ?? {}));
        levelBundles = loaded;
        contexts.clear();
    };
    /** @type {Map<string, Record<string, any>>} */
    const contexts = new Map();
    /** @type {import('./settings-model/settings-compat.js').BundleFiles} */
    let userBundles = await statedBundleFiles(lib, current);
    /** @type {import('./settings-model/settings-compat.js').BundleFiles} */
    const allBundles = (group, name) => userBundles(group, name) ?? levelBundles.get(`${group}\u0000${name}`);
    await loadLevelBundles();

    /** @type {Record<string, string> | null} */
    let userSourcesMemo = null;
    const userSources = () => (userSourcesMemo ??= assemble(current, { bundles: userBundles, extrasApiKey: extrasKey() }).sources);

    /**
     * @param {{ avatar?: string | null, groupId?: string | null }} context
     * @param {{ from: string, to: string }} range
     * @param {Record<string, any>} saved
     */
    const saveInContext = async (context, range, saved) => {
        const viewedSettings = document.view(context, range).settings;
        /** @type {Map<string, ReturnType<typeof unitOfPath>>} */
        const units = new Map();
        const walk = (/** @type {unknown} */ before, /** @type {unknown} */ after, /** @type {string[]} */ keys) => {
            if (JSON.stringify(before) === JSON.stringify(after)) return;
            const isObject = (/** @type {unknown} */ v) => v !== null && typeof v === 'object' && !Array.isArray(v);
            const unit = keys.length ? unitOfPath(keys) : null;
            if (unit && unit.kind !== 'container' && 'path' in unit && keys.join('.') === unit.path) {
                units.set(unit.path, unit);
                return;
            }
            if (unit && unit.kind !== 'container' && (!isObject(before) || !isObject(after))) {
                units.set(keys.join('.'), unit);
                return;
            }
            for (const key of new Set([...Object.keys(isObject(before) ? before : {}), ...Object.keys(isObject(after) ? after : {})])) {
                walk(isObject(before) ? before[key] : undefined, isObject(after) ? after[key] : undefined, [...keys, key]);
            }
        };
        walk(viewedSettings, saved, []);
        const refused = await writeAll(context, range, [...units.keys()].map(path => [path, getAtPath(saved, path)]));
        if (refused !== null) throw new Error(refused);
        for (const [path, unit] of units) {
            const found = route(context, range, path);
            if (unit.kind !== 'selection' || found.to !== 'level') continue;
            const name = getAtPath(saved, path);
            const file = typeof name === 'string' ? await bundleFileFromStore(lib, unit.group, name, userConnections(current)) : undefined;
            const ownedFields = file ? ownedFieldsOf(unit.group, file) : [];
            if (ownedFields.length) await document.writeLevel(found.owner, { delete: ownedFields.map(({ field }) => field) });
        }
    };

    /**
     * @param {{ avatar?: string | null, groupId?: string | null }} context
     * @param {{ from: string, to: string }} range
     * @param {string} path
     * @returns {Route}
     */
    const route = (context, range, path) => {
        const found = routeOf(context, range, path, catalogOf(document.settings.main_api, allBundles).groupOf);
        if (found.to === 'preset' && current.user.bundles[found.group] === undefined) return { to: 'none', why: `No ${found.group} preset is selected to hold ${path}.` };
        return found;
    };

    /**
     * Writes every entry where `route` sends it, or none of them when one has no place to go.
     * @param {{ avatar?: string | null, groupId?: string | null }} context
     * @param {{ from: string, to: string }} range
     * @param {[string, unknown][]} entries an entry going elsewhere than the user's place names its setting whole
     * @returns {Promise<string | null>} why nothing was written, or null
     */
    const writeAll = async (context, range, entries) => {
        const routed = entries.map(([path, value]) => ({ path, value, route: route(context, range, path) }));
        const refused = routed.find(({ route }) => route.to === 'none');
        if (refused?.route.to === 'none') return refused.route.why;
        /** @type {Map<string, { set: Record<string, unknown>, delete: string[], bundles: Record<string, string | null> }>} */
        const levels = new Map();
        /** @type {Map<string, { name: string, fields: Map<string, unknown> }>} */
        const presets = new Map();
        /** @type {[string, unknown][]} */
        const user = [];
        for (const { path, value, route } of routed) {
            if (route.to === 'user') {
                user.push([path, value]);
                continue;
            }
            const whole = unitOfPath(path.split('.'));
            if (!('path' in whole) || whole.path !== path) throw new Error(`${path} isn't a setting written whole`);
            if (route.to === 'level') {
                const change = levels.get(route.owner) ?? { set: {}, delete: [], bundles: {} };
                const { unit } = route;
                if (unit.kind === 'selection') change.bundles[unit.group] = typeof value === 'string' && value !== '' ? bundleRef(unit.group, value) : null;
                else if (value === undefined) change.delete.push(unit.field);
                else change.set[unit.field] = value;
                levels.set(route.owner, change);
            } else if (route.to === 'preset') {
                const ref = current.user.bundles[route.group];
                const bundle = presets.get(route.group) ?? { name: route.group === 'theme' ? ref : ref.slice(ref.indexOf(':') + 1), fields: new Map() };
                bundle.fields.set(route.field, value);
                presets.set(route.group, bundle);
            }
        }
        for (const [owner, change] of levels) await document.writeLevel(owner, change);
        for (const [group, { name, fields }] of presets) {
            const file = { ...(await bundleFileFromStore(lib, group, name, userConnections(current))) };
            const lengths = presetLengthKeys(group, file);
            for (const [field, value] of fields) {
                const key = field.includes('/') ? field.slice(field.indexOf('/') + 1) : Object.keys(lengths).find(key => lengths[key] === field);
                if (key === undefined) throw new Error(`no key of ${group} holds ${field}`);
                if (value === undefined) delete file[key];
                else file[key] = value;
            }
            await writeBundle(directories, group, name, file);
        }
        if (presets.size > 0) {
            userBundles = await statedBundleFiles(lib, current);
            userSourcesMemo = null;
            contexts.clear();
        }
        if (user.length === 0) return null;
        // Copied with no wait before replace() takes it, so a write made while the levels were written isn't lost.
        const next = structuredClone(document.settings);
        for (const [path, value] of user) setAtPath(next, path, structuredClone(value));
        await document.replace(next);
        return null;
    };

    /**
     * The places a view reads besides the user's: those the context was read with, else its character and group.
     * The range keeps a character or group place when it reaches that slider level; the other levels have no slider
     * position, and are kept when the range reaches the character level.
     * @param {SettingsView} context
     * @param {Set<string>} levels
     * @returns {import('./settings-cascade.js').Place[]}
     */
    const placesIn = (context, levels) => {
        const places = context.places ?? /** @type {const} */ ([[context.avatar ? `character:${context.avatar}` : '', 'character'], [context.groupId ? `group:${context.groupId}` : '', 'group']])
            .filter(([id]) => id && current.statements.levels?.[id])
            .map(([id]) => ({ level: 'character', id, ...current.statements.levels?.[id] }));
        return places.filter(place => {
            if (place.level !== 'character') return levels.has('character');
            return levels.has(place.id?.startsWith('group:') ? 'group' : 'character');
        });
    };
    const VIEWS_KEPT = 64;
    const userPlace = () => ({ level: 'user', bundles: current.user.bundles, overrides: current.user.overrides });

    /**
     * @param {SettingsView} context
     * @param {{ from: string, to: string }} range
     * @returns {{ settings: Record<string, any>, sources: Record<string, string> }}
     */
    const assembledView = (context, range) => {
        const levels = new Set(levelsIn(range));
        const closer = placesIn(context, levels);
        const whole = levels.has('preset') && levels.has('user');
        if (closer.length === 0 && whole) return { settings: document.settings, sources: userSources() };
        const key = JSON.stringify([range.from, range.to, closer]);
        let found = contexts.get(key);
        if (!found) {
            const user = {
                level: /** @type {'user'} */ ('user'),
                bundles: levels.has('preset') ? current.user.bundles : {},
                overrides: levels.has('user') ? current.user.overrides : {},
            };
            const assembled = assemble({ ...current, user }, { bundles: allBundles, extrasApiKey: extrasKey(), places: closer });
            found = { settings: assembled.settings, sources: assembled.sources };
            if (contexts.size >= VIEWS_KEPT) contexts.delete(/** @type {string} */ (contexts.keys().next().value));
            contexts.set(key, found);
        }
        return found;
    };
    /** @type {WeakMap<object, { version: number, settings: Record<string, any> }>} */
    const bounded = new WeakMap();

    let writing = Promise.resolve();
    /**
     * Queues a write of the user's model after those queued before it. Each runs as a reading of its own begun at its
     * turn, so what it reads of the store includes every write before it, whatever the caller's reading has seen.
     * @template T
     * @param {() => Promise<T>} write
     * @returns {Promise<T>}
     */
    const queued = write => writing.then(() => reading(write));
    let latest = 0;
    let settled = 0;
    /** @type {import('./settings-documents.js').OpenSettingsDocument} */
    const document = {
        settings: assemble(current, { bundles: userBundles, extrasApiKey: extrasKey() }).settings,
        settingsFor(context) {
            return document.view(context).settings;
        },
        view(context, range = FULL_RANGE) {
            const assembled = assembledView(context, range);
            const version = modelListsVersion(directories);
            let memo = bounded.get(assembled.settings);
            if (memo?.version !== version) {
                memo = { version, settings: withinAllowed(assembled.settings, source => modelListOf(directories, source)) };
                bounded.set(assembled.settings, memo);
            }
            return { settings: memo.settings, sources: assembled.sources };
        },
        saveIn(context, range, saved) {
            return saveInContext(context, range, saved);
        },
        route,
        writeAt(context, range, path, value) {
            return writeAll(context, range, [[path, value]]);
        },
        writeAll(context, range, entries) {
            return writeAll(context, range, entries);
        },
        writeLevel(owner, change) {
            const run = queued(async () => {
                const levels = structuredClone(current.statements.levels ?? {});
                const level = levels[owner] ?? {};
                for (const [group, ref] of Object.entries(change.bundles ?? {})) {
                    level.bundles ??= {};
                    if (ref === null) delete level.bundles[group];
                    else level.bundles[group] = ref;
                }
                for (const [field, value] of Object.entries(change.set ?? {})) (level.overrides ??= {})[field] = value;
                for (const field of change.delete ?? []) delete level.overrides?.[field];
                if (Object.keys(level.bundles ?? {}).length || Object.keys(level.overrides ?? {}).length) levels[owner] = level;
                else delete levels[owner];
                const nextModel = { ...current, statements: { ...current.statements, levels } };
                const written = await writeUserModel(lib, handle, nextModel, { previous: current });
                for (const warning of written.warnings) console.warn(`[settings] ${handle}: ${warning}`);
                current = withChosen({ ...nextModel, kept: written.kept }, written.chosen);
                userSourcesMemo = null;
                await loadLevelBundles();
            });
            writing = run.catch(() => {});
            return run;
        },
        async placesOf(context) {
            const places = await placesFor(store, current, context);
            await loadBundlesOf(levelBundles, places);
            return places;
        },
        resolve(places, names, prefixes = []) {
            const stating = [...places, userPlace()];
            const catalog = catalogOf(document.settings.main_api, allBundles);
            const all = new Set(names);
            for (const prefix of prefixes) {
                for (const place of stating) for (const name of Object.keys(place.overrides ?? {})) if (name.startsWith(prefix)) all.add(name);
            }
            return Object.fromEntries([...all].map(name => [name, answerOf(resolveField(stating, name, catalog))]));
        },
        async state(places, name, value, { level, place, actor, line, userAgent, session, device, avatar, groupId }) {
            const stating = [...places];
            const has = (/** @type {string} */ l, /** @type {string | undefined} */ id) => stating.some(p => p.level === l && (id === undefined || p.id === id));
            if (session && session !== 'none' && !has('tab')) stating.push({ level: 'tab', id: session });
            if (line && !has('chat')) stating.push({ level: 'chat', id: String(line.tree) });
            for (const id of [avatar ? `character:${avatar}` : null, groupId ? `group:${groupId}` : null]) if (id && !has('character', id)) stating.push({ level: 'character', id });
            if (device && !has('device')) stating.push({ level: 'device', id: device });
            if (level && level !== 'user' && place !== undefined && !has(level, place)) stating.push({ level, id: place });
            stating.push(userPlace());
            const catalog = catalogOf(document.settings.main_api, allBundles);
            const at = level === undefined ? undefined : stating.findIndex(p => p.level === level && (place === undefined || p.id === place));
            if (at === -1) throw new Error(`no ${level} place ${place ?? ''} to state ${name} at`);
            /** @type {import('./settings-cascade.js').OverrideChange | null} */
            let change;
            if (value !== undefined) change = editField(stating, name, value, catalog, at);
            else {
                const from = at ?? resolveField(stating, name, catalog).index;
                change = from !== -1 && Object.hasOwn(stating[from].overrides ?? {}, name) ? { op: 'delete', index: from, field: name } : null;
            }
            if (change) {
                await document.statePlace(stating[change.index], change.op === 'set' ? { set: { [name]: change.value } } : { delete: [name] }, { actor, line, userAgent });
            }
            const after = await document.placesOf({ session, device, avatar, groupId, ...(line ? { tree: String(line.tree), nodeId: line.at } : {}) });
            return document.resolve(after, [name])[name];
        },
        async statePlace(place, change, options) {
            if (place.level === 'character') return document.writeLevel(/** @type {string} */ (place.id), change);
            if (place.level !== 'user') return writePlace(store, place, change, options);
            const run = queued(async () => {
                const user = { ...current.user, bundles: { ...current.user.bundles }, overrides: { ...current.user.overrides } };
                for (const [group, ref] of Object.entries(change.bundles ?? {})) {
                    if (ref === null) delete user.bundles[group];
                    else user.bundles[group] = ref;
                }
                for (const [field, value] of Object.entries(change.set ?? {})) user.overrides[field] = value;
                for (const field of change.delete ?? []) delete user.overrides[field];
                const nextModel = { ...current, user };
                const written = await writeUserModel(lib, handle, nextModel, { previous: current });
                for (const warning of written.warnings) console.warn(`[settings] ${handle}: ${warning}`);
                current = withChosen({ ...nextModel, kept: written.kept }, written.chosen);
                userBundles = await statedBundleFiles(lib, current);
                userSourcesMemo = null;
                contexts.clear();
                if (settled === latest) document.settings = assemble(current, { bundles: userBundles, extrasApiKey: extrasKey() }).settings;
            });
            writing = run.catch(() => {});
            return run;
        },
        replace(next) {
            const before = document.settings;
            const nextSettings = structuredClone(next);
            document.settings = nextSettings;
            const mine = ++latest;
            const run = queued(async () => {
                const bundles = await bundlesOf(lib, nextSettings, userConnections(current));
                const was = new Map(selectedBundles(before).map(({ group, name }) => [group, name]));
                const lengthsSet = new Set();
                for (const { group, name } of selectedBundles(nextSettings)) {
                    const file = was.get(group) === name ? undefined : bundles(group, name);
                    for (const { path, key } of file ? ownedFieldsOf(group, file) : []) {
                        setAtPath(nextSettings, path, structuredClone(file?.[key]));
                        lengthsSet.add(path);
                    }
                }
                const needsUnlock = (lengthsSet.has('amount_gen') && Number(nextSettings.amount_gen) > LIMITS.response.locked.max)
                    || (lengthsSet.has('max_context') && Number(nextSettings.max_context) > LIMITS.context.locked.max);
                if (needsUnlock) setAtPath(nextSettings, 'power_user.max_context_unlocked', true);
                const nextModel = importUpstream(structuredClone(nextSettings), { bundles, newKey });
                nextModel.statements.levels = current.statements.levels;
                for (const { connection, value } of nextModel.secrets) {
                    const entity = nextModel.entities.find(e => e.key === connection);
                    if (!entity) continue;
                    entity.values.secret = value === extrasKey()
                        ? current.entities.find(e => e.key === connection)?.values.secret ?? writeSecret(directories, SECRET_KEYS.EXTRAS, value)
                        : writeSecret(directories, SECRET_KEYS.EXTRAS, value);
                }
                const written = await writeUserModel(lib, handle, nextModel, { previous: current });
                for (const warning of written.warnings) console.warn(`[settings] ${handle}: ${warning}`);
                current = withChosen({ ...nextModel, elsewhere: {}, kept: written.kept }, written.chosen);
                userBundles = bundles;
                userSourcesMemo = null;
                contexts.clear();
                if (mine === latest) document.settings = assemble(current, { bundles, extrasApiKey: extrasKey() }).settings;
            });
            writing = run.catch(() => {}).then(() => {
                settled = mine;
            });
            return run;
        },
        booksChanged(change) {
            const run = queued(async () => {
                const result = await change();
                const user = result.choosers.filter(c => c.type === TYPE.user && c.key === handle);
                const personas = result.choosers.filter(c => c.type === TYPE.persona);
                if (!user.length && !personas.length) return { ...result, settings: {} };
                const choicesByOwner = await readChoices(lib, [...user, ...personas].map(c => c.owner));
                /** @type {import('./settings-model/book-choices.js').Chosen} */
                const chosen = { personas: new Map(personas.map(c => [c.key, choicesByOwner.get(c.owner)?.get(CHOICE.lorebook)?.[0] ?? ''])) };
                if (user.length) chosen.selected = choicesByOwner.get(user[0].owner)?.get(CHOICE.selected) ?? [];
                current = withChosen(current, chosen);
                userSourcesMemo = null;
                contexts.clear();
                const before = document.settings;
                if (settled === latest) document.settings = assemble(current, { bundles: userBundles, extrasApiKey: extrasKey() }).settings;
                /** @type {Record<string, unknown>} */
                const settings = {};
                for (const path of BOOK_CHOICE_PATHS) {
                    const after = getAtPath(document.settings, path);
                    if (JSON.stringify(getAtPath(before, path)) !== JSON.stringify(after)) settings[path] = structuredClone(after);
                }
                return { ...result, settings };
            });
            writing = run.then(() => {}, () => {});
            return run;
        },
        model: () => current,
        async reset() {
            await document.replace(JSON.parse(fs.readFileSync(path.join(serverDirectory, 'default/content/settings.json'), 'utf8')));
        },
    };
    setSettingsDocument(directories, document);
}

/** @type {import('express').RequestHandler} */
export async function settingsDocumentMiddleware(request, response, next) {
    try {
        if (request.user?.directories && request.user?.profile?.handle) {
            await openSettingsDocument(request.user.directories, request.user.profile.handle);
        }
        next();
    } catch (err) {
        next(err);
    }
}
