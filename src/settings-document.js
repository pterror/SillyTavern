import fs from 'node:fs';
import path from 'node:path';

import { setSettingsDocument, settingsDocumentOf } from './settings-documents.js';
import { FILES_ASIDE, legacySettingsPath, readAllSettings, settingsDirPath } from './settings-store.js';
import { userStore } from './user-stores.js';
import { TYPE } from './library-codes.js';
import { serverHistoryToUpstream, withServerConnected } from './settings-model/connection-catalogs.js';
import { BUNDLE_FOLDERS, bundleFolder, listBundleFiles } from './bundle-files.js';
import { isBundledCopy, withBundledPresets } from './bundled-presets.js';
import { assemble, catalogOf, importUpstream, modelOf, unitOfPath, upstreamBiasKeys, valuesBySetting } from './settings-model/settings-compat.js';
import { ANY_SETTING, MODEL_LEVEL, PRESET_LEVEL, StaleStatements, changed, covers, editField, onAspect, orderIdOf, orderOf, presetId, readAlong, resolveField, singleAt, singlesOf } from './settings-cascade.js';
import { getAtPath, setAtPath } from '../public/scripts/hash-utils.js';
import { SECTION_LABELS, biasPresetNamed, presetDraft, presetOf, presetsFromFiles, presetsIn, switchStatement } from './settings-model/presets.js';
import { writeDrafts } from './settings-model/model-store.js';
import { readUserModel, withChosen, writeUserModel } from './settings-model/user-store.js';
import { CHOICE, readChoices } from './settings-model/book-choices.js';
import { saveUpstreamCharLore, importUpstreamWorlds, upstreamImportPending } from './upstream-import.js';
import { keyOf } from './settings-model/keys.js';
import { serverDirectory } from './server-directory.js';
import { withinAllowed } from '@st/settings/model-limits';
import { FULL_RANGE } from '@st/settings/protocol';
import { modelListOf, modelListsVersion } from './model-lists.js';
import { chatListAt, placesFor, statingPlaces, writePlace } from './settings-places.js';
import { membersOf, touchedBy } from './settings-model/interface-places.js';
import { pagePathsOf, schemaOf, settingNames } from '../public/scripts/setting-schemas.js';
import { connectionOfPage } from '../public/scripts/connection-settings.js';
import { connectionOf, limitedConnectionOf } from './connection.js';
import { koboldCppAt, koboldFlavorsVersion, rememberKoboldFlavor } from './backend-status.js';
import { chatTemplatesVersion, modelPlaceOf } from './model-templates.js';
import { reading } from '../engine/reads.js';
import { upstreamActiveSecret, writeSecret } from './endpoints/secrets.js';
import { read } from '../packages/features/settings/setting.js';
import { CONNECTION_MODE, CONNECTION_MODEL, CONNECTION_TYPE, CONNECTION_URL } from '../public/scripts/settings.js';
import { strictByName } from '../public/scripts/strict-settings.js';


const MODEL_REFUSAL = 'Values from the model can’t be changed.';
/** Connection settings `modelPlaceOf` reads. */
const MODEL_CONNECTION = Object.freeze([CONNECTION_TYPE, CONNECTION_MODE, CONNECTION_URL, CONNECTION_MODEL].map(setting => setting.name));

/** @type {Map<string, Promise<void>>} */
const opening = new Map();

/**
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
 * `places` from `placesOf`; without it only the character and group places are read.
 * @typedef {{ avatar?: string | null, groupId?: string | null, places?: import('./settings-cascade.js').Place[] }} SettingsView
 */

const BOOK_CHOICE_PATHS = Object.freeze(['world_info_settings']);

/**
 * @param {import('./settings-model/settings-compat.js').UserModel} model
 */
function serverHistoryIn(model) {
    const order = model.statements.order?.serverHistory ?? [];
    const servers = model.entities.filter(e => e.type === TYPE.serverHistory);
    const at = (/** @type {string} */ key) => (order.includes(key) ? order.indexOf(key) : order.length);
    return servers.sort((a, b) => at(a.key) - at(b.key));
}

/**
 * Group places (`character` level, id `group:…`) map to `group`; presets to their `preset:<key>` id.
 * @param {import('./settings-cascade.js').Place} place
 */
const levelOfPlace = place => (place.level === 'character' && place.id?.startsWith('group:') ? 'group' : orderIdOf(place));

/**
 * Slider levels, broadest first: defaults; the model level if `stating` has a model place; presets no place enables
 * (so they can be edited and enabled); then the cascade order reversed, enabled presets in position and a group
 * level below its character's.
 * @param {import('./settings-cascade.js').Place[]} stating
 * @param {import('./settings-cascade.js').Catalog} catalog
 * @param {string[]} keys all preset keys
 * @returns {string[]}
 */
function levelsRead(stating, catalog, keys) {
    const ids = readAlong(stating, ANY_SETTING, catalog).order.order.filter(id => id !== MODEL_LEVEL);
    const off = keys.map(presetId).filter(id => !ids.includes(id));
    const model = stating.some(place => place.level === MODEL_LEVEL) ? [MODEL_LEVEL] : [];
    return ['default', ...model, ...off, ...ids.flatMap(id => (id === 'character' ? ['character', 'group'] : [id])).reverse()];
}

/**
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
 * Write target: a non-user `place`, a `preset`, `user`, or `none` with the refusal in `why`.
 * @typedef {{ to: 'place', place: import('./settings-places.js').StatingPlace, unit: any }
 *   | { to: 'preset', key: string, unit: any }
 *   | { to: 'user' }
 *   | { to: 'none', why: string }} Route
 */

/**
 * `session` (whose line is its pointer's) and `device` pick the tab's places; `avatar`/`groupId` the chat owner;
 * `actor` the writer. Without session or device only owner, user, preset and default levels exist.
 * @typedef {{ avatar?: string | null, groupId?: string | null, session?: string | null, device?: string | null, actor?: import('./world-info-engine.js').Actor | null }} WriteContext
 */

/**
 * Connection settings live at per-type page paths (connection-settings.js); writes to them are stored by setting
 * name instead.
 * @param {string} name
 */
const isConnection = name => schemaOf(name)?.connection !== undefined;

/**
 * @param {string} path a setting name or a page path; a page path that is also a name is that setting's own
 */
const isName = path => schemaOf(path) !== undefined;

/**
 * @param {string} path a setting name or a page path
 * @returns {ReturnType<typeof unitOfPath>}
 */
const unitOf = path => (isName(path) ? { kind: 'field', field: path, path } : unitOfPath(path.split('.')));

const koboldCpp = (/** @type {string} */ url) => koboldCppAt(url) === true;

/**
 * Records the KoboldAI flavor implied by the picker used in a save (KoboldCpp is under text completion) so settings
 * reflect it until a detection says otherwise. A save that keeps the pick and URL doesn't override a detection.
 * @param {Record<string, any>} before page settings before the save
 * @param {Record<string, any>} after page settings after the save
 */
function notePickedKoboldFlavor(before, after) {
    const picked = connectionOfPage(after);
    const url = read(CONNECTION_URL, picked);
    if (read(CONNECTION_TYPE, picked) !== 'kobold' || typeof url !== 'string' || url === '') return;
    const was = connectionOfPage(before);
    const repicked = before.main_api !== after.main_api || read(CONNECTION_TYPE, was) !== 'kobold' || read(CONNECTION_URL, was) !== url;
    if (repicked || koboldCppAt(url) === undefined) rememberKoboldFlavor(url, after.main_api === 'textgenerationwebui');
}

/**
 * Routes a write of `path` to the first level in `levels` (the range, top down) that can hold it. Places and presets
 * hold fields only; the user level holds everything, including user-model-only data (catalogs, extension settings);
 * defaults hold nothing. If none can, `why` is the top level's refusal.
 * @param {string} path
 * @param {({ level: 'default' | 'model' | 'user' } | { level: 'preset', id: string } | import('./settings-places.js').StatingPlace)[]} levels
 * @returns {Route}
 */
function routeOf(path, levels) {
    const unit = unitOf(path);
    /** @type {string | null} */
    let refused = null;
    for (const at of levels) {
        if (at.level === 'user') return { to: 'user' };
        if (at.level === 'default') {
            refused ??= 'Defaults can’t be changed.';
        } else if (at.level === MODEL_LEVEL) {
            refused ??= MODEL_REFUSAL;
        } else if (unit.kind === 'field') {
            return at.level === PRESET_LEVEL ? { to: 'preset', key: /** @type {string} */ (at.id), unit } : { to: 'place', place: /** @type {import('./settings-places.js').StatingPlace} */ (at), unit };
        } else {
            refused ??= 'This setting can only be changed at the User level.';
        }
    }
    return { to: 'none', why: refused ?? 'This setting can’t be changed at any of these levels.' };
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
 * Section folder files to import, without unchanged copies of bundled files (`isBundledCopy`).
 * @param {import('./users.js').UserDirectoryList} directories
 * @param {string[]} warnings
 * @returns {(section: string) => { name: string, file: Record<string, any> }[]}
 */
function folderFiles(directories, warnings) {
    const skipped = (/** @type {string} */ file) => warnings.push(`${file} isn't valid JSON; left as it is, not imported`);
    return section => {
        const folder = bundleFolder(directories, section);
        if (!folder || !fs.existsSync(folder)) return [];
        return listBundleFiles(directories, section, { order: 'locale', skipped }).filter(({ name, file }) => !isBundledCopy(section, name, file));
    };
}

/**
 * `importUpstream`, where a selection of a bundled preset no stored preset has makes one of it (`withBundledPresets`).
 * A preset made only by a lookup that selected nothing (a comparison) is dropped.
 * @param {Record<string, any>} upstream
 * @param {Parameters<typeof importUpstream>[1]} options
 * @returns {import('./settings-model/settings-compat.js').UserModel}
 */
function importLinkingBundled(upstream, options) {
    const bundled = withBundledPresets(options.presets, options.newKey);
    const made = importUpstream(upstream, { ...options, presets: bundled.presets });
    const stated = JSON.stringify([made.user.statements, made.statements.levels ?? {}, made.entities.filter(e => e.type === TYPE.preset)]);
    made.entities.push(...bundled.drafts.filter(d => stated.includes(JSON.stringify(onAspect(presetId(d.key))))));
    return made;
}

/**
 * The model a user's upstream settings and section folder files convert to.
 * @param {Record<string, any>} upstream
 * @param {Partial<import('./users.js').UserDirectoryList>} directories read for the section folders only
 * @param {Pick<Parameters<typeof importUpstream>[1], 'newKey' | 'newSecret' | 'activeSecret'>} options
 * @returns {{ made: import('./settings-model/settings-compat.js').UserModel, warnings: string[], skipped: import('./settings-model/presets.js').Skipped[] }}
 *   `skipped`: section file keys dropped, by preset name
 */
export function upstreamModel(upstream, directories, { newKey, newSecret, activeSecret }) {
    /** @type {string[]} */
    const warnings = [];
    const biasKeys = upstreamBiasKeys(upstream, newKey);
    const connections = upstream.oai_settings?.bind_preset_to_connection !== false;
    const files = presetsFromFiles(folderFiles(/** @type {import('./users.js').UserDirectoryList} */ (directories), warnings), newKey, undefined, name => biasKeys.get(name), { connections });
    const made = importLinkingBundled(upstream, { presets: files.presets, newKey, biasKeys, newSecret, activeSecret });
    made.entities.unshift(...files.drafts);
    return { made, warnings: [...warnings, ...files.warnings, ...made.warnings], skipped: files.skipped };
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
        const { made, warnings } = upstreamModel(upstream, directories, { newKey, newSecret: (key, value, label) => writeSecret(directories, key, value, label), activeSecret: key => upstreamActiveSecret(directories, key) });
        const written = await writeUserModel(lib, handle, made);
        for (const warning of [...warnings, ...written.warnings]) console.warn(`[settings] ${handle}: ${warning}`);
        model = await readUserModel(lib, handle);
        if (!model) throw new Error(`no settings model for ${handle} after conversion`);
    }
    // Files added to a section folder since conversion become presets, unless the section already has a preset named
    // `name` or `name (SECTION_LABELS[section])`.
    /** @type {string[]} */
    const arrivedWarnings = [];
    const had = presetsIn(model.entities);
    const list = folderFiles(directories, arrivedWarnings);
    const isNew = (/** @type {string} */ section, /** @type {string} */ name) => had.named(section, name) === undefined && had.named(section, `${name} (${SECTION_LABELS[section]})`) === undefined;
    const names = new Set(model.entities.filter(e => e.type === TYPE.preset).map(e => presetOf(e).name));
    const hadPresets = model.entities.filter(e => e.type === TYPE.preset).map(presetOf);
    const arrived = presetsFromFiles(section => list(section).filter(({ name }) => isNew(section, name)), newKey, names, name => biasPresetNamed(hadPresets, name));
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

    /** @type {{ model: object, catalog: import('./settings-cascade.js').Catalog } | null} */
    let catalogMemo = null;
    const catalog = () => {
        if (catalogMemo?.model !== current) catalogMemo = { model: current, catalog: catalogOf(presetsIn(current.entities).statements) };
        return catalogMemo.catalog;
    };
    const presetKeys = () => presetsIn(current.entities).keys();
    /**
     * Presets at an end of `range` that no place enables; read anyway so a slider handle on one shows and edits it.
     * @param {import('./settings-cascade.js').Place[]} closer
     * @param {{ from: string, to: string }} range
     */
    const viewedIn = (closer, range) => {
        const switchedOn = new Set(readAlong([...closer, userPlace()], ANY_SETTING, catalog()).order.presets);
        return [...new Set([range.from, range.to])].filter(level => level.startsWith(`${PRESET_LEVEL}:`)).map(level => level.slice(PRESET_LEVEL.length + 1)).filter(key => !switchedOn.has(key));
    };
    /** @type {Map<string, { settings: Record<string, any>, sources: Record<string, string>, connection: Record<string, unknown>, connectionSources: Record<string, string> }>} */
    const contexts = new Map();
    /** @type {{ sources: Record<string, string>, connection: Record<string, unknown>, connectionSources: Record<string, string> } | null} */
    let userSourcesMemo = null;
    const userPlace = () => ({ level: 'user', statements: current.user.statements });
    /**
     * The model place of the connection `closer` and the user level resolve to, if its model gives values.
     * @param {import('./settings-cascade.js').Place[]} closer
     * @returns {import('./settings-cascade.js').Place[]}
     */
    const modelPlaces = (closer) => {
        const stating = [...closer, userPlace()];
        const values = Object.fromEntries(MODEL_CONNECTION.map(name => [name, resolveField(stating, name, catalog()).value]));
        const place = modelPlaceOf(connectionOf(values));
        return place ? [place] : [];
    };
    /** @param {import('./settings-cascade.js').Place[]} closer */
    const statingAt = closer => [...closer, userPlace(), ...modelPlaces(closer)];
    const userAssembled = () => (userSourcesMemo ??= assemble(current, { places: modelPlaces([]), koboldCpp }));
    const userSources = () => userAssembled().sources;
    const assembleUser = () => assemble(current, { places: modelPlaces([]), koboldCpp }).settings;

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
        // Drop `ignored` paths: no longer read, though the page may still send them (e.g. an old selection).
        const written = [...units].filter(([, unit]) => unit.kind !== 'ignored').map(([path]) => path);
        const refused = await writeAll(context, range, written.map(path => [path, getAtPath(saved, path)]), viewedSettings);
        if (refused !== null) throw new Error(refused);
    };

    /** @param {WriteContext} context */
    const statingOf = async (context) => {
        const where = { session: context.session ?? null, device: context.device ?? null, avatar: context.avatar ?? null, groupId: context.groupId ?? null };
        const places = await document.placesOf(where);
        return { ...(await statingPlaces(store, { ...where, places })), read: places };
    };

    /**
     * Levels of the context, broadest first, each with its write target place.
     * @param {WriteContext} context
     */
    const levelsAt = async (context) => {
        const { places, line, read } = await statingOf(context);
        const levels = levelsRead(statingAt(read), catalog(), presetKeys());
        /** @type {({ level: 'default' | 'model' | 'user' } | { level: 'preset', id: string } | import('./settings-places.js').StatingPlace)[]} */
        const at = levels.flatMap(level => {
            if (level === 'default' || level === 'user' || level === MODEL_LEVEL) return [{ level }];
            if (level.startsWith(`${PRESET_LEVEL}:`)) return [{ level: PRESET_LEVEL, id: level.slice(PRESET_LEVEL.length + 1) }];
            return places.filter(place => place.level === level);
        });
        return { levels, at, line, read };
    };

    /**
     * `routeOf` for each path, plus the chat line chat-level statements are written at.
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
     * Rewrites page connection paths in `entries` as the named connection settings they change; the page holds them at
     * per-type paths that the picker switches.
     * @param {[string, unknown][]} entries
     * @param {Record<string, any>} viewed settings the paths apply to
     * @returns {[string, unknown][]}
     */
    const connectionByName = (entries, viewed) => {
        const ofPage = ([path]) => !isConnection(path) && isConnection(/** @type {any} */ (unitOf(path)).field ?? '');
        if (!entries.some(ofPage)) return entries;
        const saved = structuredClone(viewed);
        for (const [path, value] of entries.filter(ofPage)) setAtPath(saved, path, structuredClone(value));
        const before = connectionOfPage(viewed);
        const after = connectionOfPage(saved);
        // Settings held at two page paths (the secret, OpenRouter routing) are written as given, regardless of mode.
        for (const [path, value] of entries.filter(ofPage)) {
            const name = /** @type {string} */ (/** @type {any} */ (unitOf(path)).field);
            if (!['type', 'mode', 'model', 'url'].includes(/** @type {string} */ (schemaOf(name)?.connection))) after[name] = value;
        }
        notePickedKoboldFlavor(viewed, saved);
        // Settings the current type has no path for (fixed service URL, KoboldAI model) are kept; the mode only
        // exists for types that have two.
        const named = [...new Set([...Object.keys(after), ...(Object.hasOwn(before, CONNECTION_MODE.name) ? [CONNECTION_MODE.name] : [])])]
            .filter(name => JSON.stringify(before[name]) !== JSON.stringify(after[name]))
            .map(name => /** @type {[string, unknown]} */ ([name, after[name]]));
        return [...entries.filter(entry => !ofPage(entry)), ...named];
    };

    /**
     * Writes each entry where `routeOf` sends it; all-or-nothing if any entry routes to `none`.
     * @param {WriteContext} context
     * @param {{ from: string, to: string }} range
     * @param {[string, unknown][]} entries by setting name or page path; non-user entries must name a whole setting
     * @param {Record<string, any>} [viewed] settings as the range shows them
     * @returns {Promise<string | null>} refusal reason, or null on success
     */
    const writeAll = async (context, range, entries, viewed) => {
        entries = connectionByName(entries, viewed ?? document.view(context, range).settings);
        const { routes, line } = await routesOf(context, range, entries.map(([path]) => path));
        const routed = entries.map(([path, value]) => ({ path, value, route: /** @type {Route} */ (routes.get(path)) }));
        const refused = routed.find(({ route }) => route.to === 'none');
        if (refused?.route.to === 'none') return refused.route.why;
        /** @typedef {{ set: Record<string, unknown>, delete: string[], put: import('./settings-cascade.js').Statement[] }} Change */
        /** @type {Map<string, Change & { place: import('./settings-places.js').StatingPlace }>} */
        const changes = new Map();
        /** @type {Map<string, Change>} */
        const presetChanges = new Map();
        /** @type {[string, unknown][]} */
        const user = [];
        for (const { path, value, route } of routed) {
            if (route.to === 'user') {
                user.push([path, value]);
                continue;
            }
            if (route.to === 'none') continue;
            const whole = unitOf(path);
            if (!('path' in whole) || whole.path !== path) throw new Error(`${path} is not a whole-setting path`);
            const id = route.to === 'place' ? `${route.place.level}\u0000${route.place.id}` : route.key;
            const change = route.to === 'place'
                ? changes.get(id) ?? { place: route.place, set: {}, delete: [], put: [] }
                : presetChanges.get(id) ?? { set: {}, delete: [], put: [] };
            const { unit } = route;
            if (value === undefined) change.delete.push(unit.field);
            else change.set[unit.field] = value;
            if (route.to === 'place') changes.set(id, /** @type {any} */ (change));
            else presetChanges.set(id, change);
        }
        for (const { place, ...change } of changes.values()) await statePlaceOf(place, change, { actor: context.actor ?? null, line });
        if (presetChanges.size) {
            const put = [...presetChanges].flatMap(([key, change]) => {
                const preset = current.entities.find(e => e.type === TYPE.preset && e.key === key);
                if (!preset) return [];
                const { name, statements } = presetOf(preset);
                return [{ key, name, statements: changed(statements, change) }];
            });
            await document.writePresets({ put });
        }
        const named = user.filter(([path]) => isName(path));
        const paths = user.filter(([path]) => !isName(path));
        if (paths.length) {
            // Clone synchronously before replace() so writes made during the awaits above aren't lost.
            const next = structuredClone(document.settings);
            for (const [path, value] of paths) setAtPath(next, path, structuredClone(value));
            await document.replace(next);
        }
        if (named.length) {
            await document.statePlace({ level: 'user' }, {
                set: Object.fromEntries(named.filter(([, value]) => value !== undefined).map(([name, value]) => [name, structuredClone(value)])),
                delete: named.filter(([, value]) => value === undefined).map(([name]) => name),
            }, { actor: context.actor ?? null });
        }
        return null;
    };

    /**
     * Non-user places: `context.places`, else the character and group places.
     * @param {SettingsView} context
     * @returns {import('./settings-cascade.js').Place[]}
     */
    const placesIn = (context) => context.places ?? [context.avatar ? `character:${context.avatar}` : '', context.groupId ? `group:${context.groupId}` : '']
        .filter(id => id && current.statements.levels?.[id])
        .map(id => ({ level: 'character', id, statements: current.statements.levels?.[id]?.statements ?? [] }));
    const VIEWS_KEPT = 64;

    /**
     * @param {SettingsView} context
     * @param {{ from: string, to: string }} range
     * @returns {{ settings: Record<string, any>, sources: Record<string, string>, connection: Record<string, unknown>, connectionSources: Record<string, string> }}
     */
    const assembledView = (context, range) => {
        const closer = placesIn(context);
        const model = modelPlaces(closer);
        const levels = levelsRead([...closer, userPlace(), ...model], catalog(), presetKeys());
        const within = withinRange(levels, range);
        const viewing = viewedIn(closer, range);
        const top = levels.indexOf(range.to);
        if (closer.length === 0 && range.from === 'default' && top >= levels.indexOf('user') && levels.slice(top + 1).every(level => !level.startsWith(`${PRESET_LEVEL}:`))) {
            const { connection, connectionSources } = userAssembled();
            return { settings: document.settings, sources: userSources(), connection, connectionSources };
        }
        const key = JSON.stringify([range.from, range.to, closer, viewing]);
        let found = contexts.get(key);
        if (!found) {
            const assembled = assemble(current, { places: [...closer, ...model], within, viewing, koboldCpp });
            found = { settings: assembled.settings, sources: assembled.sources, connection: assembled.connection, connectionSources: assembled.connectionSources };
            if (contexts.size >= VIEWS_KEPT) contexts.delete(/** @type {string} */ (contexts.keys().next().value));
            contexts.set(key, found);
        }
        return found;
    };
    /** @type {WeakMap<object, { version: number, settings: Record<string, any>, values: Record<string, unknown>, valueSources: Record<string, string> }>} */
    const bounded = new WeakMap();
    /** Memo of the last `interfaceOf` result, keyed by model and places. */
    /** @type {{ model: object, key: string, members: Record<string, string[]>, touching: Record<string, string[]>, metaOf: (name: string) => Record<string, unknown>, cycles: import('./settings-documents.js').Cycle[] } | null} */
    let interfaceMemo = null;

    let writing = Promise.resolve();
    /**
     * Serializes writes. Each runs in a fresh reading started at its turn, so it sees all earlier writes regardless of
     * the caller's reading.
     * @template T
     * @param {() => Promise<T>} write
     * @returns {Promise<T>}
     */
    const queued = write => writing.then(() => reading(write));
    let latest = 0;
    let settled = 0;
    let koboldFlavorsSeen = koboldFlavorsVersion();
    let chatTemplatesSeen = chatTemplatesVersion();
    /**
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
            // Re-assemble when a KoboldAI flavor detection or a server's chat template changed since the last view.
            if (koboldFlavorsSeen !== koboldFlavorsVersion() || chatTemplatesSeen !== chatTemplatesVersion()) {
                koboldFlavorsSeen = koboldFlavorsVersion();
                chatTemplatesSeen = chatTemplatesVersion();
                userSourcesMemo = null;
                contexts.clear();
                if (settled === latest) document.settings = assembleUser();
            }
            const assembled = assembledView(context, range);
            const version = modelListsVersion(directories);
            const connection = limitedConnectionOf(connectionOf(assembled.connection));
            let memo = bounded.get(assembled.settings);
            if (memo?.version !== version) {
                const { values, valueSources } = valuesBySetting(assembled);
                const allowed = withinAllowed(values, source => modelListOf(directories, source), connection);
                const moved = Object.keys(allowed).filter(name => allowed[name] !== values[name]);
                const settings = moved.length === 0 ? assembled.settings : structuredClone(assembled.settings);
                for (const name of moved) for (const at of pagePathsOf(name)) setAtPath(settings, at, allowed[name]);
                memo = { version, settings, values: allowed, valueSources };
                bounded.set(assembled.settings, memo);
            }
            return { settings: memo.settings, sources: assembled.sources, values: memo.values, valueSources: memo.valueSources, connection };
        },
        saveIn(context, range, saved) {
            return saveInContext(context, range, saved);
        },
        async route(context, range, path) {
            return /** @type {Route} */ ((await routesOf(context, range, [path])).routes.get(path));
        },
        async statementsAt(context, level) {
            if (level === 'user') return structuredClone(current.user.statements);
            if (level.startsWith(`${PRESET_LEVEL}:`)) {
                const stated = catalog().preset?.(level.slice(PRESET_LEVEL.length + 1));
                return stated ? structuredClone(stated) : null;
            }
            const { read } = await statingOf(context);
            const place = (level === MODEL_LEVEL ? modelPlaces(read) : read).find(p => levelOfPlace(p) === level);
            return place ? structuredClone(place.statements ?? []) : null;
        },
        async listAt(context, level) {
            if (level !== 'chat') return document.statementsAt(context, level);
            const { line } = await levelsAt(context);
            return line ? chatListAt(store.chats, line) : null;
        },
        async editAt(context, level, change) {
            const { at, line } = await levelsAt(context);
            const place = at.find(p => (p.level === PRESET_LEVEL ? presetId(/** @type {string} */ (p.id)) : p.level) === level);
            if (!place || place.level === 'default') return 'Defaults can’t be changed.';
            if (place.level === MODEL_LEVEL) return MODEL_REFUSAL;
            if (place.level === PRESET_LEVEL && !catalog().preset?.(/** @type {string} */ (place.id))) return 'The preset no longer exists.';
            try {
                if (place.level === 'user' || place.level === PRESET_LEVEL) await document.statePlace(place, change, { actor: context.actor ?? null });
                else await statePlaceOf(/** @type {import('./settings-places.js').StatingPlace} */ (place), change, { actor: context.actor ?? null, line });
            } catch (error) {
                if (error instanceof StaleStatements) return error.message;
                throw error;
            }
            return null;
        },
        async interfaceOf(context, places) {
            const { levels, read } = await levelsAt(context);
            const stating = statingAt(read);
            const key = JSON.stringify([stating, places]);
            if (interfaceMemo?.model !== current || interfaceMemo.key !== key) {
                const orders = new Map(settingNames().map(name => [name, orderOf(stating, name, catalog())]));
                const metas = new Map([...orders].map(([name, order]) => [name, order.meta]));
                /** @type {Map<string, import('./settings-documents.js').Cycle>} the settings of each set of statements making a cycle */
                const cycles = new Map();
                for (const [name, order] of orders) {
                    if (!order.cycle) continue;
                    const statements = order.cycling.map(({ level, id, at, statement }) => ({ level: levelOfPlace({ level, ...(id === undefined ? {} : { id }) }), at, statement }));
                    const key = JSON.stringify(statements);
                    if (!cycles.has(key)) cycles.set(key, { settings: [], statements });
                    cycles.get(key)?.settings.push(name);
                }
                const metaOf = (/** @type {string} */ name) => metas.get(name) ?? { name };
                const members = membersOf(places, settingNames(), metaOf);
                /** @type {Record<string, import('./settings-cascade.js').Statement[]>} */
                const lists = {};
                for (const level of levels) {
                    if (level === 'user') lists[level] = current.user.statements;
                    else if (level.startsWith(`${PRESET_LEVEL}:`)) lists[level] = catalog().preset?.(level.slice(PRESET_LEVEL.length + 1)) ?? [];
                    else lists[level] = stating.filter(place => levelOfPlace(place) === level).flatMap(place => place.statements ?? []);
                }
                interfaceMemo = { model: current, key, members, touching: touchedBy(lists, members, metaOf), metaOf, cycles: [...cycles.values()] };
            }
            return interfaceMemo;
        },
        presetsGiving(context, range, paths, except = []) {
            const { sources } = document.view(context, range);
            const within = (/** @type {string[]} */ prefixes, /** @type {string} */ path) => prefixes.some(prefix => path === prefix || path.startsWith(`${prefix}.`));
            const under = (/** @type {string} */ path) => within(paths, path) && !within(except, path);
            const giving = new Set(Object.entries(sources).filter(([path, level]) => under(path) && level.startsWith(`${PRESET_LEVEL}:`)).map(([, level]) => level.slice(PRESET_LEVEL.length + 1)));
            const names = new Map(current.entities.filter(e => e.type === TYPE.preset).map(e => [e.key, presetOf(e).name]));
            const read = readAlong([...placesIn(context), userPlace()], ANY_SETTING, { ...catalog(), viewing: viewedIn(placesIn(context), range) }).order.presets;
            return read.filter(key => giving.has(key)).map(key => names.get(key) ?? key);
        },
        async switchAt(context, range, key, on, { show = false } = {}) {
            const { levels, at, line } = await levelsAt(context);
            if (!levels.includes(range.to)) throw new Error(`no level ${range.to}`);
            const level = at.find(place => (place.level === PRESET_LEVEL ? presetId(/** @type {string} */ (place.id)) : place.level) === range.to);
            if (!level || level.level === 'default') return 'Defaults can’t be changed.';
            if (level.level === MODEL_LEVEL) return MODEL_REFUSAL;
            // The new switch is put first, so this preset reads before presets the level enabled earlier.
            const itself = level.level === PRESET_LEVEL && level.id === key;
            const change = { put: [switchStatement(key, on)], delete: show && !itself ? Object.keys(singlesOf({ statements: catalog().preset?.(key) ?? [] })) : [] };
            if (level.level === 'user') {
                await document.statePlace(level, change, { actor: context.actor ?? null });
            } else if (level.level === PRESET_LEVEL) {
                if (!catalog().preset?.(/** @type {string} */ (level.id))) return 'The preset no longer exists.';
                await document.statePlace(level, change, { actor: context.actor ?? null });
            } else {
                await statePlaceOf(/** @type {import('./settings-places.js').StatingPlace} */ (level), change, { actor: context.actor ?? null, line });
            }
            return null;
        },
        async levelsOf(context) {
            const { levels, at, read } = await levelsAt(context);
            const presets = new Map(current.entities.filter(e => e.type === TYPE.preset).map(e => [e.key, presetOf(e).name]));
            const on = new Set(readAlong([...read, userPlace()], ANY_SETTING, catalog()).order.presets);
            return levels.flatMap(level => {
                if (level === 'default' || level === 'user') return [{ level, name: null }];
                if (level === MODEL_LEVEL) return [{ level, name: modelPlaces(read)[0]?.id ?? null }];
                if (level.startsWith(`${PRESET_LEVEL}:`)) {
                    const key = level.slice(PRESET_LEVEL.length + 1);
                    return [{ level, name: presets.get(key) ?? null, on: on.has(key) }];
                }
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
                if (change.unless?.(levels[owner]?.statements ?? [])) return false;
                const statements = changed(levels[owner]?.statements, change);
                if (statements.length) levels[owner] = { statements };
                else delete levels[owner];
                await commit({ ...current, statements: { ...current.statements, levels } });
                return true;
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
                    ...(change.put ?? []).map(p => presetDraft(p.key, p.name, p.statements)),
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
        servers() {
            return serverHistoryToUpstream(serverHistoryIn(current));
        },
        serverConnected(label, url) {
            const run = queued(async () => {
                const servers = withServerConnected(serverHistoryIn(current), label, url, Date.now());
                const entities = [...current.entities.filter(e => e.type !== TYPE.serverHistory), ...servers];
                const statements = { ...current.statements, order: { ...current.statements.order, serverHistory: servers.map(e => e.key) } };
                await commit({ ...current, entities, statements });
                if (settled === latest) document.settings = assembleUser();
            });
            writing = run.catch(() => {});
            return run;
        },
        placesOf(context) {
            return placesFor(store, current, context);
        },
        resolve(places, names, set = false) {
            const stating = statingAt(places);
            const answers = strictByName(Object.fromEntries(names.map(name => [name, answerOf(resolveField(stating, name, catalog()))])));
            if (set === false) return answers;
            const stated = new Set(readAlong(stating, ANY_SETTING, catalog()).order.read.flatMap(place => Object.keys(singlesOf(place))));
            for (const name of stated) {
                if (Object.hasOwn(answers, name)) continue;
                const resolved = resolveField(stating, name, catalog());
                if (covers(set, resolved.order.meta)) answers[name] = answerOf(resolved);
            }
            return answers;
        },
        async state(places, name, value, { level, place, actor, line, userAgent, session, device, avatar, groupId }) {
            if (level === MODEL_LEVEL) throw new Error(`state: ${name} can't be stated at level ${MODEL_LEVEL}`);
            const closer = [...places];
            const has = (/** @type {string} */ l, /** @type {string | undefined} */ id) => closer.some(p => p.level === l && (id === undefined || p.id === id));
            if (session && session !== 'none' && !has('tab')) closer.push({ level: 'tab', id: session });
            if (line && !has('chat')) closer.push({ level: 'chat', id: String(line.tree) });
            for (const id of [avatar ? `character:${avatar}` : null, groupId ? `group:${groupId}` : null]) if (id && !has('character', id)) closer.push({ level: 'character', id });
            if (device && !has('device')) closer.push({ level: 'device', id: device });
            if (level && level !== 'user' && level !== PRESET_LEVEL && place !== undefined && !has(level, place)) closer.push({ level, id: place });
            const stating = statingAt(closer);
            const { read } = readAlong(stating, name, catalog()).order;
            const at = level === undefined ? undefined : read.findIndex(p => p.level === level && (place === undefined || p.id === place));
            if (at === -1) throw new Error(`no ${level} place ${place ?? ''} for ${name}`);
            /** @type {import('./settings-cascade.js').OverrideChange | null} */
            let change;
            if (value !== undefined) change = editField(stating, name, value, catalog(), at);
            else {
                const from = at ?? resolveField(stating, name, catalog()).index;
                change = from !== -1 && read[from].level !== MODEL_LEVEL && singleAt(read[from], name) !== undefined ? { op: 'delete', index: from, field: name } : null;
            }
            if (change) {
                await document.statePlace(read[change.index], change.op === 'set' ? { set: { [name]: change.value } } : { delete: [name] }, { actor, line, userAgent });
            }
            const after = await document.placesOf({ session, device, avatar, groupId, ...(line ? { tree: String(line.tree), nodeId: line.at } : {}) });
            return document.resolve(after, [name])[name];
        },
        async statePlace(place, change, options) {
            if (place.level === 'character') {
                await document.writeLevel(/** @type {string} */ (place.id), change);
                return;
            }
            if (place.level === PRESET_LEVEL) {
                const preset = current.entities.find(e => e.type === TYPE.preset && e.key === place.id);
                if (!preset) throw new Error(`no preset ${place.id}`);
                const { key, name, statements } = presetOf(preset);
                return document.writePresets({ put: [{ key, name, statements: changed(statements, change) }] });
            }
            if (place.level !== 'user') return writePlace(store, place, change, options);
            const run = queued(async () => {
                await commit({ ...current, user: { ...current.user, statements: changed(current.user.statements, change) } });
                if (settled === latest) document.settings = assembleUser();
            });
            writing = run.catch(() => {});
            return run;
        },
        replace(next, { upstream = false } = {}) {
            const nextSettings = structuredClone(next);
            notePickedKoboldFlavor(document.settings, nextSettings);
            document.settings = nextSettings;
            const mine = ++latest;
            const run = queued(async () => {
                const presets = presetsIn(current.entities);
                // The page only sends single-setting values; keep the user's other statements unless importing upstream
                // settings.
                const nextModel = upstream ? importLinkingBundled(nextSettings, { presets, newKey, newSecret: (key, value, label) => writeSecret(directories, key, value, label), activeSecret: key => upstreamActiveSecret(directories, key) }) : modelOf(nextSettings, { presets, newKey, statements: current.user.statements });
                // Keep preset and logit bias entities; older stores hold bias lists and proxies until their one-off
                // conversion to presets (convert-logit-bias-and-last-opened.mjs, restore-lost-settings.mjs).
                nextModel.entities.push(...current.entities.filter(e => (e.type === TYPE.preset || e.type === TYPE.biasList || e.type === TYPE.proxy) && !nextModel.entities.some(d => d.type === e.type && d.key === e.key)));
                nextModel.statements.levels = current.statements.levels;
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
