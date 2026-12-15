import fs from 'node:fs';
import path from 'node:path';

import { setSettingsDocument, settingsDocumentOf } from './settings-documents.js';
import { FILES_ASIDE, legacySettingsPath, readAllSettings, settingsDirPath } from './settings-store.js';
import { userStore } from './user-stores.js';
import { TYPE } from './library-codes.js';
import { SECRET_KEYS, readSecret, writeSecret } from './endpoints/secrets.js';
import { BUNDLE_FOLDERS, bundleFolder, listBundleFiles } from './bundle-files.js';
import { assemble, catalogOf, importUpstream, modelOf, selectedBundles, unitOfPath } from './settings-model/settings-compat.js';
import { ANY_SETTING, ON_PREFIX, ORDER_PREFIX, PRESET_LEVEL, editField, orderIdOf, presetId, readAlong, resolveField } from './settings-cascade.js';
import { getAtPath, setAtPath } from '../public/scripts/hash-utils.js';
import { SECTION_LABELS, presetDraft, presetOf, presetsFromFiles, presetsIn, sectionFile, switchingIn } from './settings-model/presets.js';
import { writeDrafts } from './settings-model/model-store.js';
import { readUserModel, withChosen, writeUserModel } from './settings-model/user-store.js';
import { CHOICE, readChoices, takeUpstreamLastOpened } from './settings-model/book-choices.js';
import { saveUpstreamCharLore, importUpstreamWorlds, upstreamImportPending } from './upstream-import.js';
import { keyOf } from './settings-model/keys.js';
import { serverDirectory } from './server-directory.js';
import { withinAllowed } from '@st/settings/model-limits';
import { SERVER_OWNED_PATHS } from './settings-hash.js';
import { FULL_RANGE, LIMITS } from '@st/settings/protocol';
import { presetLengthKeys } from '../public/scripts/preset-file-keys.js';
import { modelListOf, modelListsVersion } from './model-lists.js';
import { placesFor, statingPlaces, writePlace } from './settings-places.js';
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
        ...(r.order.cycle ? { cycle: r.order.cycle.map(step => step.order) } : {}),
    };
}

/**
 * What a view is read for: the places read for it (`placesOf`), or only its character and group.
 * @typedef {{ avatar?: string | null, groupId?: string | null, places?: import('./settings-cascade.js').Place[] }} SettingsView
 */

const BOOK_CHOICE_PATHS = Object.freeze(['world_info_settings', 'power_user.persona_data']);

/**
 * The settings level of a place the cascade reads: a group's place is at the group level, a preset's is its own.
 * @param {import('./settings-cascade.js').Place} place
 */
const levelOfPlace = place => (place.level === 'character' && place.id?.startsWith('group:') ? 'group' : orderIdOf(place));

/**
 * The levels of the places given and the user's, broadest first, as the slider shows them: the defaults, then every
 * preset no place switches on, so it can be edited and switched on, then the order the cascade reads settings in,
 * reversed, each preset switched on in its place, a group's level below its character's.
 * @param {import('./settings-cascade.js').Place[]} stating closest first, the user's last
 * @param {import('./settings-cascade.js').Catalog} catalog
 * @param {string[]} keys every preset's key
 * @returns {string[]}
 */
function levelsRead(stating, catalog, keys) {
    const ids = readAlong(stating, ANY_SETTING, catalog).order.order;
    const off = keys.map(presetId).filter(id => !ids.includes(id));
    return ['default', ...off, ...ids.flatMap(id => (id === 'character' ? ['character', 'group'] : [id])).reverse()];
}

/**
 * Whether a place is within a range of the levels given.
 * @param {string[]} levels broadest first
 * @param {{ from: string, to: string }} range
 * @returns {(place: import('./settings-cascade.js').Place) => boolean}
 */
function withinRange(levels, { from, to }) {
    const [low, high] = [levels.indexOf(from), levels.indexOf(to)];
    if (low === -1 || high === -1 || low > high) throw new Error(`no level range ${from}..${to}`);
    const inside = new Set(levels.slice(low, high + 1));
    return place => inside.has(levelOfPlace(place));
}

/**
 * Where a write goes. `place`: stated at a place other than the user's. `preset`: stated in a preset. `none`: nowhere,
 * for the reason given.
 * @typedef {{ to: 'place', place: import('./settings-places.js').StatingPlace, unit: any }
 *   | { to: 'preset', key: string, unit: any }
 *   | { to: 'user' }
 *   | { to: 'none', why: string }} Route
 */

/**
 * What a write is made for: the tab whose places it states at (`session`, whose line is its pointer's, and `device`),
 * the chat's owner, and who makes it. Without a session or a device only the owner's, the user's, the presets' and the
 * default levels are there.
 * @typedef {{ avatar?: string | null, groupId?: string | null, session?: string | null, device?: string | null, actor?: import('./world-info-engine.js').Actor | null }} WriteContext
 */

/**
 * Where a write of `path` goes: to the first level of `levels`, the range's levels the context has from its top down,
 * that holds it. A place or a preset holds a field or a section's selection. The user's level holds every setting,
 * among them what only the user's model holds (catalogs, extension settings and the like). The defaults hold none.
 * Nothing holding it, the answer is why the top level doesn't.
 * @param {string} path
 * @param {({ level: 'default' | 'user' } | { level: 'preset', id: string } | import('./settings-places.js').StatingPlace)[]} levels
 * @returns {Route}
 */
function routeOf(path, levels) {
    const unit = unitOfPath(path.split('.'));
    /** @type {string | null} */
    let refused = null;
    for (const at of levels) {
        if (at.level === 'user') return { to: 'user' };
        if (at.level === 'default') {
            refused ??= 'Defaults can’t be changed.';
        } else if (unit.kind === 'field' || unit.kind === 'selection') {
            return at.level === PRESET_LEVEL ? { to: 'preset', key: /** @type {string} */ (at.id), unit } : { to: 'place', place: /** @type {import('./settings-places.js').StatingPlace} */ (at), unit };
        } else {
            refused ??= 'Only the User level holds this setting.';
        }
    }
    return { to: 'none', why: refused ?? 'No level of the range holds this setting.' };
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

/**
 * The files of each section's folder.
 * @param {import('./users.js').UserDirectoryList} directories
 * @param {string[]} warnings
 * @returns {(section: string) => { name: string, file: Record<string, any> }[]}
 */
function folderFiles(directories, warnings) {
    const skipped = (/** @type {string} */ file) => warnings.push(`${file} isn't valid JSON; left as it is, not imported`);
    return section => {
        const folder = bundleFolder(directories, section);
        return folder && fs.existsSync(folder) ? listBundleFiles(directories, section, { order: 'locale', skipped }) : [];
    };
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
        /** @type {string[]} */
        const warnings = [];
        const files = presetsFromFiles(folderFiles(directories, warnings), newKey);
        const made = importUpstream(upstream, { presets: files.presets, newKey });
        made.entities.unshift(...files.drafts);
        for (const { value } of made.secrets) writeSecret(directories, SECRET_KEYS.EXTRAS, value);
        const written = await writeUserModel(lib, handle, made);
        for (const warning of [...warnings, ...files.warnings, ...made.warnings, ...written.warnings]) console.warn(`[settings] ${handle}: ${warning}`);
        await takeUpstreamLastOpened(lib, handle, upstream);
        model = await readUserModel(lib, handle);
        if (!model) throw new Error(`the settings of ${handle} weren't there after their conversion`);
    }
    // Files put in a section's folder since are presets too, unless a preset of the section has the name, as it is or
    // told apart by the section's label.
    /** @type {string[]} */
    const arrivedWarnings = [];
    const had = presetsIn(model.entities);
    const list = folderFiles(directories, arrivedWarnings);
    const isNew = (/** @type {string} */ section, /** @type {string} */ name) => had.named(section, name) === undefined && had.named(section, `${name} (${SECTION_LABELS[section]})`) === undefined;
    const names = new Set(model.entities.filter(e => e.type === TYPE.preset).map(e => presetOf(e).name));
    const arrived = presetsFromFiles(section => list(section).filter(({ name }) => isNew(section, name)), newKey, names);
    for (const warning of [...arrivedWarnings, ...arrived.warnings]) console.warn(`[settings] ${handle}: ${warning}`);
    if (arrived.drafts.length) {
        await writeDrafts(lib, arrived.drafts);
        model = /** @type {import('./settings-model/settings-compat.js').UserModel} */ (await readUserModel(lib, handle));
    }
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

    /** @type {{ model: object, catalog: import('./settings-cascade.js').Catalog } | null} */
    let catalogMemo = null;
    const catalog = () => {
        if (catalogMemo?.model !== current) catalogMemo = { model: current, catalog: catalogOf(presetsIn(current.entities).statements) };
        return catalogMemo.catalog;
    };
    const presetKeys = () => presetsIn(current.entities).keys();
    /**
     * The presets no place switches on that a range has an end on: read though off, so the handle put on one shows it
     * and edits it.
     * @param {import('./settings-cascade.js').Place[]} closer
     * @param {{ from: string, to: string }} range
     */
    const viewedIn = (closer, range) => {
        const switchedOn = new Set(readAlong([...closer, userPlace()], ANY_SETTING, catalog()).order.presets);
        return [...new Set([range.from, range.to])].filter(level => level.startsWith(`${PRESET_LEVEL}:`)).map(level => level.slice(PRESET_LEVEL.length + 1)).filter(key => !switchedOn.has(key));
    };
    /** @type {Map<string, { settings: Record<string, any>, sources: Record<string, string> }>} */
    const contexts = new Map();
    /** @type {Record<string, string> | null} */
    let userSourcesMemo = null;
    const userSources = () => (userSourcesMemo ??= assemble(current, { extrasApiKey: extrasKey() }).sources);
    const assembleUser = () => assemble(current, { extrasApiKey: extrasKey() }).settings;
    const userPlace = () => ({ level: 'user', overrides: current.user.overrides });

    /**
     * @param {WriteContext} context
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
        const { routes, line } = await routesOf(context, range, [...units.keys()]);
        for (const [path, unit] of units) {
            const found = routes.get(path);
            if (unit.kind !== 'selection' || found?.to !== 'place') continue;
            const name = getAtPath(saved, path);
            const key = typeof name === 'string' ? presetsIn(current.entities).named(unit.group, name) : undefined;
            const file = key === undefined ? undefined : sectionFile(unit.group, catalog().preset?.(key) ?? {});
            const ownedFields = file ? ownedFieldsOf(unit.group, file) : [];
            if (ownedFields.length) await statePlaceOf(found.place, { delete: ownedFields.map(({ field }) => field) }, { actor: context.actor ?? null, line });
        }
    };

    /** @param {WriteContext} context */
    const statingOf = async (context) => {
        const where = { session: context.session ?? null, device: context.device ?? null, avatar: context.avatar ?? null, groupId: context.groupId ?? null };
        const places = await document.placesOf(where);
        return { ...(await statingPlaces(store, { ...where, places })), read: places };
    };

    /**
     * The levels of a context's places, broadest first, each with the place a write there states at.
     * @param {WriteContext} context
     */
    const levelsAt = async (context) => {
        const { places, line, read } = await statingOf(context);
        const levels = levelsRead([...read, userPlace()], catalog(), presetKeys());
        /** @type {({ level: 'default' | 'user' } | { level: 'preset', id: string } | import('./settings-places.js').StatingPlace)[]} */
        const at = levels.flatMap(level => {
            if (level === 'default' || level === 'user') return [{ level }];
            if (level.startsWith(`${PRESET_LEVEL}:`)) return [{ level: PRESET_LEVEL, id: level.slice(PRESET_LEVEL.length + 1) }];
            return places.filter(place => place.level === level);
        });
        return { levels, at, line, read };
    };

    /**
     * Where each write of `paths` goes (`routeOf`), and the line a chat statement is made at.
     * @param {WriteContext} context
     * @param {{ from: string, to: string }} range
     * @param {string[]} paths
     * @returns {Promise<{ routes: Map<string, Route>, line: { tree: bigint, at: string | null } | null, read: import('./settings-cascade.js').Place[] }>}
     */
    const routesOf = async (context, range, paths) => {
        const { levels, at, line, read } = await levelsAt(context);
        const [low, high] = [levels.indexOf(range.from), levels.indexOf(range.to)];
        if (low === -1 || high === -1 || low > high) throw new Error(`no level range ${range.from}..${range.to}`);
        const inside = new Set(levels.slice(low, high + 1));
        const inRange = at.filter(level => inside.has(level.level === PRESET_LEVEL ? presetId(/** @type {string} */ (level.id)) : level.level)).reverse();
        return { routes: new Map(paths.map(path => [path, routeOf(path, inRange)])), line, read };
    };

    /**
     * @param {import('./settings-places.js').StatingPlace} place
     * @param {import('./settings-places.js').PlaceChange} change
     * @param {{ actor: import('./world-info-engine.js').Actor | null, line: { tree: bigint, at: string | null } | null }} options
     */
    const statePlaceOf = async (place, change, options) => {
        if (place.level === 'character' || place.level === 'group') await document.writeLevel(place.id, change);
        else await writePlace(store, place, change, options);
    };

    /**
     * Writes every entry where `routeOf` sends it, or none of them when one has no place to go. A section's selection
     * written at a place or a preset switches its preset on there, and the others holding the section off (`switchingIn`).
     * @param {WriteContext} context
     * @param {{ from: string, to: string }} range
     * @param {[string, unknown][]} entries an entry going elsewhere than the user's place names its setting whole
     * @returns {Promise<string | null>} why nothing was written, or null
     */
    const writeAll = async (context, range, entries) => {
        const { routes, line, read } = await routesOf(context, range, entries.map(([path]) => path));
        const routed = entries.map(([path, value]) => ({ path, value, route: /** @type {Route} */ (routes.get(path)) }));
        const refused = routed.find(({ route }) => route.to === 'none');
        if (refused?.route.to === 'none') return refused.route.why;
        const presets = presetsIn(current.entities);
        /** @type {Map<string, { place: import('./settings-places.js').StatingPlace, set: Record<string, unknown>, delete: string[] }>} */
        const changes = new Map();
        /** @type {Map<string, { set: Record<string, unknown>, delete: string[] }>} */
        const presetChanges = new Map();
        /** @type {[string, unknown][]} */
        const user = [];
        for (const { path, value, route } of routed) {
            if (route.to === 'user') {
                user.push([path, value]);
                continue;
            }
            if (route.to === 'none') continue;
            const whole = unitOfPath(path.split('.'));
            if (!('path' in whole) || whole.path !== path) throw new Error(`${path} isn't a setting written whole`);
            const id = route.to === 'place' ? `${route.place.level}\u0000${route.place.id}` : route.key;
            const change = route.to === 'place'
                ? changes.get(id) ?? { place: route.place, set: {}, delete: [] }
                : presetChanges.get(id) ?? { set: {}, delete: [] };
            const { unit } = route;
            if (unit.kind === 'selection') {
                const stated = Object.hasOwn(change.set, ON_PREFIX) ? change.set[ON_PREFIX]
                    : route.to === 'place' ? read.find(p => levelOfPlace(p) === route.place.level && p.id === route.place.id)?.overrides?.[ON_PREFIX]
                        : catalog().preset?.(route.key)?.[ON_PREFIX];
                const key = typeof value === 'string' && value !== '' ? presets.named(unit.group, value) : undefined;
                if (key === undefined && typeof value === 'string' && value !== '') return `No preset of its kind is named “${value}”.`;
                change.set[ON_PREFIX] = switchingIn(stated, unit.group, key, presets);
            } else if (value === undefined) change.delete.push(unit.field);
            else change.set[unit.field] = value;
            if (route.to === 'place') changes.set(id, /** @type {any} */ (change));
            else presetChanges.set(id, change);
        }
        for (const { place, ...change } of changes.values()) await statePlaceOf(place, change, { actor: context.actor ?? null, line });
        if (presetChanges.size) {
            const put = [...presetChanges].flatMap(([key, change]) => {
                const preset = current.entities.find(e => e.type === TYPE.preset && e.key === key);
                if (!preset) return [];
                const { name, overrides } = presetOf(preset);
                const next = { ...overrides, ...change.set };
                for (const field of change.delete) delete next[field];
                return [{ key, name, overrides: next }];
            });
            await document.writePresets({ put });
        }
        if (user.length === 0) return null;
        // Copied with no wait before replace() takes it, so a write made while the levels were written isn't lost.
        const next = structuredClone(document.settings);
        for (const [path, value] of user) setAtPath(next, path, structuredClone(value));
        await document.replace(next);
        return null;
    };

    /**
     * The places a view reads besides the user's: those the context was read with, else its character's and group's.
     * @param {SettingsView} context
     * @returns {import('./settings-cascade.js').Place[]}
     */
    const placesIn = (context) => context.places ?? [context.avatar ? `character:${context.avatar}` : '', context.groupId ? `group:${context.groupId}` : '']
        .filter(id => id && current.statements.levels?.[id])
        .map(id => ({ level: 'character', id, ...current.statements.levels?.[id] }));
    const VIEWS_KEPT = 64;

    /**
     * @param {SettingsView} context
     * @param {{ from: string, to: string }} range
     * @returns {{ settings: Record<string, any>, sources: Record<string, string> }}
     */
    const assembledView = (context, range) => {
        const closer = placesIn(context);
        const levels = levelsRead([...closer, userPlace()], catalog(), presetKeys());
        const within = withinRange(levels, range);
        const viewing = viewedIn(closer, range);
        const top = levels.indexOf(range.to);
        if (closer.length === 0 && range.from === 'default' && top >= levels.indexOf('user') && levels.slice(top + 1).every(level => !level.startsWith(`${PRESET_LEVEL}:`))) {
            return { settings: document.settings, sources: userSources() };
        }
        const key = JSON.stringify([range.from, range.to, closer, viewing]);
        let found = contexts.get(key);
        if (!found) {
            const assembled = assemble(current, { extrasApiKey: extrasKey(), places: closer, within, viewing });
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
    /**
     * Stores the model given as the user's, from what the current one is.
     * @param {import('./settings-model/settings-compat.js').UserModel} nextModel
     * @param {import('./world-info-engine.js').Actor | null} [actor]
     */
    const commit = async (nextModel, actor = null) => {
        const written = await writeUserModel(lib, handle, nextModel, { previous: current, actor });
        for (const warning of written.warnings) console.warn(`[settings] ${handle}: ${warning}`);
        current = withChosen({ ...nextModel, kept: written.kept }, written.chosen);
        userSourcesMemo = null;
        contexts.clear();
    };
    /** @type {import('./settings-documents.js').OpenSettingsDocument} */
    const document = {
        settings: assembleUser(),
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
        async route(context, range, path) {
            return /** @type {Route} */ ((await routesOf(context, range, [path])).routes.get(path));
        },
        async statementsAt(context, level) {
            if (level === 'user') return structuredClone(current.user.overrides);
            if (level.startsWith(`${PRESET_LEVEL}:`)) {
                const stated = catalog().preset?.(level.slice(PRESET_LEVEL.length + 1));
                return stated ? structuredClone(stated) : null;
            }
            const { read } = await statingOf(context);
            const place = read.find(p => levelOfPlace(p) === level);
            return place ? structuredClone(place.overrides ?? {}) : null;
        },
        async switchedOn(context) {
            const { read } = await statingOf(context);
            return readAlong([...read, userPlace()], ANY_SETTING, catalog()).order.presets;
        },
        async switchAt(context, range, key, on) {
            const { levels, at, line, read } = await levelsAt(context);
            if (!levels.includes(range.to)) throw new Error(`no level ${range.to}`);
            const level = at.find(place => (place.level === PRESET_LEVEL ? presetId(/** @type {string} */ (place.id)) : place.level) === range.to);
            if (!level || level.level === 'default') return 'Defaults can’t be changed.';
            // Switched on, it goes first, so it is read before the presets the level switched on before.
            const switched = (/** @type {unknown} */ stated) => {
                const rest = { ...(stated && typeof stated === 'object' && !Array.isArray(stated) ? stated : {}) };
                delete rest[presetId(key)];
                return on ? { [presetId(key)]: true, ...rest } : { ...rest, [presetId(key)]: false };
            };
            if (level.level === 'user') {
                await document.statePlace(level, { set: { [ON_PREFIX]: switched(current.user.overrides[ON_PREFIX]) } }, { actor: context.actor ?? null });
            } else if (level.level === PRESET_LEVEL) {
                const stated = catalog().preset?.(/** @type {string} */ (level.id));
                if (!stated) return 'The preset no longer exists.';
                await document.statePlace(level, { set: { [ON_PREFIX]: switched(stated[ON_PREFIX]) } }, { actor: context.actor ?? null });
            } else {
                const place = /** @type {import('./settings-places.js').StatingPlace} */ (level);
                const stated = read.find(p => levelOfPlace(p) === place.level && p.id === place.id)?.overrides?.[ON_PREFIX];
                await statePlaceOf(place, { set: { [ON_PREFIX]: switched(stated) } }, { actor: context.actor ?? null, line });
            }
            return null;
        },
        async levelsOf(context) {
            const { levels, at } = await levelsAt(context);
            const presets = new Map(current.entities.filter(e => e.type === TYPE.preset).map(e => [e.key, presetOf(e).name]));
            return levels.flatMap(level => {
                if (level === 'default' || level === 'user') return [{ level, name: null }];
                if (level.startsWith(`${PRESET_LEVEL}:`)) return [{ level, name: presets.get(level.slice(PRESET_LEVEL.length + 1)) ?? null }];
                const place = /** @type {import('./settings-places.js').StatingPlace | undefined} */ (at.find(p => p.level === level));
                return place ? [{ level, name: place.name ?? null }] : [];
            });
        },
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
                for (const [field, value] of Object.entries(change.set ?? {})) (level.overrides ??= {})[field] = value;
                for (const field of change.delete ?? []) delete level.overrides?.[field];
                if (Object.keys(level.overrides ?? {}).length) levels[owner] = level;
                else delete levels[owner];
                await commit({ ...current, statements: { ...current.statements, levels } });
            });
            writing = run.catch(() => {});
            return run;
        },
        presets() {
            return current.entities.filter(e => e.type === TYPE.preset).map(presetOf);
        },
        writePresets(change) {
            const run = queued(async () => {
                const gone = new Set([...(change.delete ?? []), ...(change.put ?? []).map(p => p.key)]);
                const entities = [
                    ...current.entities.filter(e => e.type !== TYPE.preset || !gone.has(e.key)),
                    ...(change.put ?? []).map(p => presetDraft(p.key, p.name, p.overrides)),
                ];
                await commit({ ...current, entities });
                if (settled === latest) document.settings = assembleUser();
            });
            writing = run.catch(() => {});
            return run;
        },
        writePersonas(change, actor) {
            const run = queued(async () => {
                const gone = new Set([...(change.delete ?? []), ...(change.set ?? []).map(({ avatar }) => avatar)]);
                const entities = [
                    ...current.entities.filter(e => e.type !== TYPE.persona || !gone.has(e.key)),
                    ...(change.set ?? []).map(({ avatar, record }) => ({ type: TYPE.persona, key: avatar, values: { ...record } })),
                ];
                await commit({ ...current, entities }, actor);
                if (settled === latest) document.settings = assembleUser();
            });
            writing = run.catch(() => {});
            return run;
        },
        placesOf(context) {
            return placesFor(store, current, context);
        },
        resolve(places, names, prefixes = []) {
            const stating = [...places, userPlace()];
            const all = new Set(names);
            if (prefixes.length) {
                for (const place of readAlong(stating, ANY_SETTING, catalog()).order.read) {
                    for (const name of Object.keys(place.overrides ?? {})) if (prefixes.some(prefix => name.startsWith(prefix))) all.add(name);
                }
            }
            return Object.fromEntries([...all].map(name => [name, answerOf(resolveField(stating, name, catalog()))]));
        },
        async state(places, name, value, { level, place, actor, line, userAgent, session, device, avatar, groupId }) {
            const stating = [...places];
            const has = (/** @type {string} */ l, /** @type {string | undefined} */ id) => stating.some(p => p.level === l && (id === undefined || p.id === id));
            if (session && session !== 'none' && !has('tab')) stating.push({ level: 'tab', id: session });
            if (line && !has('chat')) stating.push({ level: 'chat', id: String(line.tree) });
            for (const id of [avatar ? `character:${avatar}` : null, groupId ? `group:${groupId}` : null]) if (id && !has('character', id)) stating.push({ level: 'character', id });
            if (device && !has('device')) stating.push({ level: 'device', id: device });
            if (level && level !== 'user' && level !== PRESET_LEVEL && place !== undefined && !has(level, place)) stating.push({ level, id: place });
            stating.push(userPlace());
            const { read } = readAlong(stating, name, catalog()).order;
            const at = level === undefined ? undefined : read.findIndex(p => p.level === level && (place === undefined || p.id === place));
            if (at === -1) throw new Error(`no ${level} place ${place ?? ''} to state ${name} at`);
            /** @type {import('./settings-cascade.js').OverrideChange | null} */
            let change;
            if (value !== undefined) change = editField(stating, name, value, catalog(), at);
            else {
                const from = at ?? resolveField(stating, name, catalog()).index;
                change = from !== -1 && Object.hasOwn(read[from].overrides ?? {}, name) ? { op: 'delete', index: from, field: name } : null;
            }
            if (change) {
                await document.statePlace(read[change.index], change.op === 'set' ? { set: { [name]: change.value } } : { delete: [name] }, { actor, line, userAgent });
            }
            const after = await document.placesOf({ session, device, avatar, groupId, ...(line ? { tree: String(line.tree), nodeId: line.at } : {}) });
            return document.resolve(after, [name])[name];
        },
        async statePlace(place, change, options) {
            if (place.level === 'character') return document.writeLevel(/** @type {string} */ (place.id), change);
            if (place.level === PRESET_LEVEL) {
                const preset = current.entities.find(e => e.type === TYPE.preset && e.key === place.id);
                if (!preset) throw new Error(`no preset ${place.id}`);
                const { key, name, overrides } = presetOf(preset);
                const next = { ...overrides, ...change.set };
                for (const field of change.delete ?? []) delete next[field];
                return document.writePresets({ put: [{ key, name, overrides: next }] });
            }
            if (place.level !== 'user') return writePlace(store, place, change, options);
            const run = queued(async () => {
                const user = { ...current.user, overrides: { ...current.user.overrides } };
                for (const [field, value] of Object.entries(change.set ?? {})) user.overrides[field] = value;
                for (const field of change.delete ?? []) delete user.overrides[field];
                await commit({ ...current, user });
                if (settled === latest) document.settings = assembleUser();
            });
            writing = run.catch(() => {});
            return run;
        },
        replace(next, { upstream = false } = {}) {
            const before = document.settings;
            const nextSettings = structuredClone(next);
            document.settings = nextSettings;
            const mine = ++latest;
            const run = queued(async () => {
                const presets = presetsIn(current.entities);
                const fileOf = (/** @type {string} */ section, /** @type {string} */ name) => {
                    const key = presets.named(section, name);
                    return key === undefined ? undefined : sectionFile(section, presets.statements(key) ?? {});
                };
                const was = new Map(selectedBundles(before).map(({ group, name }) => [group, name]));
                const lengthsSet = new Set();
                for (const { group, name } of selectedBundles(nextSettings)) {
                    const file = was.get(group) === name ? undefined : fileOf(group, name);
                    for (const { path, key } of file ? ownedFieldsOf(group, file) : []) {
                        setAtPath(nextSettings, path, structuredClone(file?.[key]));
                        lengthsSet.add(path);
                    }
                }
                const needsUnlock = (lengthsSet.has('amount_gen') && Number(nextSettings.amount_gen) > LIMITS.response.locked.max)
                    || (lengthsSet.has('max_context') && Number(nextSettings.max_context) > LIMITS.context.locked.max);
                if (needsUnlock) setAtPath(nextSettings, 'power_user.max_context_unlocked', true);
                // The page holds no switch or order; the user's go on unless upstream's settings replace them.
                const given = structuredClone(nextSettings);
                if (!upstream) {
                    for (const [id, value] of Object.entries(current.user.overrides)) {
                        if ((id.startsWith(ON_PREFIX) || id.startsWith(ORDER_PREFIX)) && !Object.hasOwn(given, id)) given[id] = structuredClone(value);
                    }
                }
                const nextModel = (upstream ? importUpstream : modelOf)(given, { presets, newKey });
                nextModel.entities.push(...current.entities.filter(e => e.type === TYPE.preset && !nextModel.entities.some(d => d.type === TYPE.preset && d.key === e.key)));
                nextModel.statements.levels = current.statements.levels;
                for (const { value } of nextModel.secrets) if (value !== extrasKey()) writeSecret(directories, SECRET_KEYS.EXTRAS, value);
                await commit({ ...nextModel, elsewhere: {} });
                if (mine === latest) document.settings = assembleUser();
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
                if (settled === latest) document.settings = assembleUser();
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
            await document.replace(JSON.parse(fs.readFileSync(path.join(serverDirectory, 'default/content/settings.json'), 'utf8')), { upstream: true });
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
