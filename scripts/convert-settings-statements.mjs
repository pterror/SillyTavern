// One-off: converts each user's stored settings from overrides maps to statement lists (docs/design/settings.md,
// Statements). Run it once on the data, with the server stopped, then delete it; the app reads only the new shapes.
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const USAGE = `Usage: bun scripts/convert-settings-statements.mjs --data-root <data folder> [--user <handle>] [--dry-run]
Converts, in each user folder holding a store/ (or only --user's), the settings stored as overrides maps to statement
lists: the user's settings and every character's and group's, each preset, and the statements at every tab, device,
world, bookmark and chat (a chat's as one list at its root and one at each message stating something), as
the app now reads them, under the settings' names now, the view settings' values as their types (a list's tag
filters one value). Each text completion backend's server stated becomes a preset of its own: the user's backend in
use's switched on at the user, a place's for a backend it doesn't state switched on at that place; the greeting a tab
showed for a character is stated at the character; KoboldAI's 'gui' choice is the setting kobold/gui_settings on,
another choice (older ones at the top level) switches on the KoboldAI preset of its name, and each KoboldAI preset
states the setting off. A user's value the presets the user switches on give already is left out. In every list, a
statement naming a setting by the page's path of it, as one was before it was declared, is renamed to the setting,
and a statement of a removed setting is left out. --dry-run prints what would change and writes nothing. Run it with the server stopped.`;

const { values: args } = parseArgs({ options: { 'data-root': { type: 'string' }, user: { type: 'string' }, 'dry-run': { type: 'boolean' } } });
const dataRoot = args['data-root'];
const dry = args['dry-run'] === true;
if (!dataRoot) {
    console.error(USAGE);
    process.exit(2);
}

const { setConfigFilePath } = await import('../src/util.js');
setConfigFilePath(path.join(ROOT, 'default', 'config.yaml'));
const { loadEngine } = await import('../engine/load.js');
const { STORE_DIR, closeUserStores, setStoreEngine, userStore } = await import('../src/user-stores.js');
const { CHAT_SETTING, CHAT_STATEMENTS, STATEMENT_PREFIX, TYPE, chatStatementsAt } = await import('../src/library-codes.js');
const { basedOn, historyWrites } = await import('../src/entity-values.js');
const { BOOKMARK_FIELD, PLACE_FIELD } = await import('../src/settings-places.js');
const { ORDER, PRESET_LEVEL, VALUE, changed, nameIs, onAspect, resolveField, singleOf, singles, singlesOf } = await import('../src/settings-cascade.js');
const { REMOVED_SETTING_PATHS, catalogOf } = await import('../src/settings-model/settings-compat.js');
const { VIEW_SETTINGS, schemaOf, settingAtPage, settingNames } = await import('../public/scripts/setting-schemas.js');
const { holdsSection, presetDraft, switchStatement } = await import('../src/settings-model/presets.js');
const { keyOf } = await import('../src/settings-model/keys.js');
const { writeDrafts } = await import('../src/settings-model/model-store.js');
const { processesHolding } = await import('../src/store-processes.js');

/** @typedef {import('../src/settings-cascade.js').Statement} Statement */

const ON = 'on/';
const ORDER_NAMES = 'order/';
const OVERRIDE = 'o:';
const SETTINGS_FIELD = `${STATEMENT_PREFIX}settings`;
const PRESET_STATEMENTS = 'statements';
const PAGE = 500;

const TEXT_SOURCE = 'connection/text/source';
const TEXT_URL = 'connection/text/url';
/** A backend's server, before the one setting `connection/text/url`: `connection/text/<backend>/url`. */
const OLD_TEXT_URL = /^connection\/text\/([^/]+)\/url$/;
/** The greeting a tab showed for a character, before the setting `greeting` at the character: `view/greeting/<avatar>`. */
const OLD_GREETING = 'view/greeting/';
const GREETING = 'greeting';
/** Names stored for a section's choice, which no setting has now (presets are switched on): the order of each
 * section's preset list. Their statements are left out. */
const RETIRED = Object.freeze(['power_user.preset_order', 'preset_order']);
/** KoboldAI's preset choice, `gui` (KoboldAI's own settings: `KOBOLD_GUI` on) or a preset's name (the preset
 * switched on, `KOBOLD_GUI` off), at the page's path and, before it, at the top level. */
const KOBOLD_CHOICES = Object.freeze(['kai_settings.preset_settings', 'preset_settings']);
const KOBOLD_GUI = 'kobold/gui_settings';
/** The KoboldAI presets of the user being converted, by name. @type {Map<string, string>} */
let koboldPresets = new Map();
/** The KoboldAI preset names chosen that no preset has, with how many statements chose each. @type {Map<string, number>} */
const missingKobold = new Map();

/** Each view setting's former name, and how its value was kept then: as it is, or as text of a number, a boolean or
 * JSON; `folder` text where 'none' stated none. */
/** @type {Record<string, [string, 'same' | 'number' | 'boolean' | 'json' | 'folder']>} */
const OLD_VIEW = Object.freeze({
    'view/panel/right/open': ['panel/right/open', 'same'],
    'view/panel/right/pinned': ['panel/right/pinned', 'same'],
    'view/panel/charInfo/open': ['panel/char_info/open', 'same'],
    'view/panel/charInfo/pinned': ['panel/char_info/pinned', 'same'],
    'view/panel/left/open': ['panel/left/open', 'same'],
    'view/panel/left/pinned': ['panel/left/pinned', 'same'],
    'view/charInfo/tab': ['char_info/tab', 'same'],
    'view/settings/range': ['settings_panel/range', 'same'],
    'view/DrawerOrder': ['drawer_order', 'json'],
    'view/characterList/place': ['character_list/place', 'same'],
    'view/Characters_PerPage': ['character_list/page_size', 'number'],
    'view/characterSearchFormVisible': ['character_list/search_form_visible', 'boolean'],
    'view/characterListTagMode': ['character_list/tag_mode', 'same'],
    'view/characterListRanges': ['character_list/ranges', 'json'],
    'view/characterListFolderCase': ['character_list/folder_case', 'folder'],
    'view/CharacterListRandomSortSeed': ['character_list/random_seed', 'number'],
    'view/characterSearchReadProgress': ['character_list/search_read_progress', 'json'],
    'view/characterListViewId': ['character_list/view_id', 'same'],
    'view/characterListViewName': ['character_list/view_name', 'same'],
    'view/characterListViewDraft': ['character_list/view_draft', 'json'],
    'view/characterListViewApplied': ['character_list/view_applied', 'json'],
    'view/GroupCandidates_PerPage': ['group_candidates/page_size', 'number'],
    'view/GroupMembers_PerPage': ['group_members/page_size', 'number'],
    'view/FeatherlessModels_PerPage': ['featherless_models/page_size', 'number'],
});
/** A list's tag filters, before one value: `view/<list>_tag_<id>` a tag's state, `view/<list>_TagFilterState_<FAV|GROUP>`
 * the favorites' and groups' filters', and `view/<list>_tagname_<id>` a copy of a tag's name, which is dropped. */
const OLD_TAG_FILTER = /^view\/(CharacterList|GroupCandidates|GroupMembers)_(?:tag_(.+)|tagname_.+|TagFilterState_(FAV|GROUP))$/;
const TAG_FILTERS = Object.freeze({ CharacterList: 'character_list/tag_filters', GroupCandidates: 'group_candidates/tag_filters', GroupMembers: 'group_members/tag_filters' });

/** The settings removed (no code read them, or the Extras API's), by their names then and the page's paths of them,
 * under either of which a statement may name one. Their statements are left out. */
const REMOVED = new Set([
    'allow_name1_display', 'allow_name2_display', 'experimental_macro_engine', 'lazy_load', 'macro_text_color',
    'message_token_count_enabled', 'never_resize_avatars', 'context/trim_sentences', 'auto_fix_generated_markdown',
    'console_log_prompts', 'removeXML', 'smooth_streaming', 'smooth_streaming_no_think', 'smooth_streaming_speed',
    'image_overswipe', 'instruct/extensions', 'context/extensions', 'sysprompt/extensions', 'reasoning/extensions',
    'chat/extensions', 'text/extensions', 'kobold/extensions', 'novel/extensions', 'chat/api_url_scale',
    'connection/extras/url', 'connection/extras/auto_connect', 'currentVersion', 'background/animated',
    'background/color', 'background/file', 'background/folders', 'background/thumbnail', 'background/title',
    ...REMOVED_SETTING_PATHS,
]);
/** @type {Map<string, number>} each removed setting's name, with how many statements of it were left out */
const removedNames = new Map();

/** The settings a kind's files hold under keys of their own, by their former names, `<kind>/<key>`. */
const OLD_FILE_NAMES = new Map(settingNames().flatMap((name) => {
    const { file, sections = [] } = schemaOf(name) ?? {};
    return file === undefined ? [] : sections.map(section => /** @type {[string, string]} */ ([`${section}/${file}`, name]));
}));

/** Each setting's former names, for the old prefixes that named it. */
const OLD_NAMES = new Map();
for (const [old, now] of [...OLD_FILE_NAMES, ...Object.entries(OLD_VIEW).map(([old, [now]]) => [old, now])]) OLD_NAMES.set(now, [...(OLD_NAMES.get(now) ?? []), old]);

/** The old names and prefixes no setting has now, each with how many statements of it were left out or kept as they
 * were, and the old switches of one backend's settings, which cover the one server setting now; reported at the end. */
/** @type {Map<string, number>} */
const unconverted = new Map();
/** @type {Map<string, number>} */
const unknownNames = new Map();
/** @type {Map<string, number>} */
const retired = new Map();
/** @type {Map<string, number>} */
const backendSwitches = new Map();

const count = (/** @type {Map<string, number>} */ map, /** @type {string} */ name) => map.set(name, (map.get(name) ?? 0) + 1);

/**
 * A setting's name now, from the name the app stored it by: the same; a kind's setting's, a view setting's or a
 * setting that had the page's path as its name; a backend's server's, the one server's; a list's tag's filter's, the
 * list's tag filters'. A name none of these is kept as it was, and reported.
 * @param {string} old
 * @returns {string}
 */
function nameNow(old) {
    if (schemaOf(old) !== undefined) return old;
    if (OLD_TEXT_URL.test(old)) return TEXT_URL;
    const now = OLD_FILE_NAMES.get(old) ?? settingAtPage(old) ?? OLD_VIEW[old]?.[0];
    if (now !== undefined) return now;
    const list = OLD_TAG_FILTER.exec(old)?.[1];
    if (list !== undefined) return TAG_FILTERS[/** @type {keyof typeof TAG_FILTERS} */ (list)];
    count(unknownNames, old);
    return old;
}

/**
 * A view setting's value now, from its former name and value: undefined for a name that wasn't a view setting's,
 * null for a value stating none.
 * @param {string} old
 * @param {unknown} value
 * @returns {{ name: string, value: unknown } | null | undefined}
 */
function viewNow(old, value) {
    const [name, kept] = OLD_VIEW[old] ?? [];
    if (name === undefined) return undefined;
    if (kept === 'number') return value === '' || !Number.isFinite(Number(value)) ? null : { name, value: Number(value) };
    if (kept === 'boolean') return { name, value: value === true || value === 'true' };
    if (kept === 'folder') return !value || value === 'none' ? null : { name, value: String(value) };
    if (kept === 'json' && typeof value === 'string') {
        try { return { name, value: JSON.parse(value) }; } catch { return null; }
    }
    return { name, value };
}

/**
 * The settings an old `on/…` or `order/…` name was about: `''` every setting, a name ending in `/` every setting
 * whose name began with it then, as the list of their names now (the view settings, all under `view/` then, their
 * predicate), else the one setting. Null for a prefix no setting's
 * name began with.
 * @param {string} name what follows `on/` or `order/`
 * @returns {import('../src/settings-cascade.js').Predicate | null}
 */
function predicateOf(name) {
    if (name === '') return true;
    if (!name.endsWith('/')) return nameIs(nameNow(name));
    if (name === 'view/') return VIEW_SETTINGS;
    // The backends' servers, each its own setting under connection/text/<backend>/, are the one setting now.
    const names = settingNames().filter(setting => setting.startsWith(name)
        || OLD_NAMES.get(setting)?.some(old => old.startsWith(name))
        || (setting === TEXT_URL && /^connection\/(text\/([^/]+\/)?)?$/.test(name)));
    if (!names.length) return null;
    return names.length === 1 ? nameIs(names[0]) : { or: names.map(setting => nameIs(setting)) };
}

/**
 * How specific an old name was: the cascade read a place's `<name>`, then its prefixes, longest first, then `''`.
 * @param {string} name
 */
const rankOf = name => (name === '' ? 0 : name.endsWith('/') ? name.length : Number.MAX_SAFE_INTEGER);

/**
 * The server presets made for the user being converted, by backend and server (`openServers`).
 * @type {{ handle: string, taken: Set<string>, keys: Map<string, string>, drafts: import('../src/settings-model/entity-draft.js').EntityDraft[] } | null}
 */
let servers = null;

/**
 * The preset of a backend's server, as an import of upstream's settings makes one: named "<backend> server" (a number
 * added when the name is taken), stating the backend and its server; one per backend and server.
 * @param {string} type
 * @param {string} url
 * @param {string} hint its key's
 * @returns {string} its key
 */
function serverPreset(type, url, hint) {
    const made = /** @type {NonNullable<typeof servers>} */ (servers);
    const id = `${type}\u0000${url}`;
    const had = made.keys.get(id);
    if (had !== undefined) return had;
    let name = `${type} server`;
    for (let n = 2; made.taken.has(name); n++) name = `${type} server ${n}`;
    made.taken.add(name);
    const key = keyOf(made.handle, hint);
    made.keys.set(id, key);
    made.drafts.push(presetDraft(key, name, singles({ [TEXT_SOURCE]: type, [TEXT_URL]: url })));
    console.log(`  preset ${key}: "${name}", the server of ${type}`);
    return key;
}

/**
 * The backends' servers a place other than the user's stated: the one of the backend the place states is its server;
 * each other one a preset switched on at the place.
 * @param {Record<string, string>} urls by backend
 * @param {Record<string, unknown>} overrides the place's map
 * @param {string} label
 * @returns {Statement[]}
 */
function placeServers(urls, overrides, label) {
    const source = overrides[TEXT_SOURCE];
    /** @type {Statement[]} */
    const out = [];
    for (const [type, url] of Object.entries(urls)) {
        if (type === source) {
            out.push({ set: nameIs(TEXT_URL), aspect: VALUE, value: url });
            continue;
        }
        const key = serverPreset(type, url, `preset:server:${type}:${url}`);
        console.log(`  ${label}: the server of ${type}, a backend it doesn't state, is preset ${key}, switched on there`);
        out.push(switchStatement(key));
    }
    return out;
}

/**
 * A place's overrides map as statements: each value its setting's own statement, in the map's order, then each
 * `order/…` and `on/…` as statements of the settings it named, the most specific first. A place read only its most
 * specific `on/…` map for a setting, so each switch of a less specific one leaves out the settings a more specific one
 * names; the switches of one map keep its order, which is the order its presets are read in. The backends' servers go
 * to `servers`, whose statements follow the values; the greetings a tab showed go to `greetings`, by avatar.
 * @param {Record<string, unknown>} overrides
 * @param {{ label?: string, servers?: (urls: Record<string, string>) => Statement[], greetings?: (avatar: string, value: unknown) => void }} [how]
 * @returns {Statement[]}
 */
function statementsOf(overrides, { label = 'a place', servers: serversOf = urls => placeServers(urls, overrides, label), greetings } = {}) {
    /** @type {Statement[]} */
    const values = [];
    /** @type {{ name: string, value: unknown }[]} */
    const orders = [];
    /** @type {{ name: string, value: unknown }[]} */
    const switches = [];
    /** @type {Record<string, string>} */
    const urls = {};
    /** @type {Statement[]} the KoboldAI preset chosen, switched on */
    const switched = [];
    /** @type {Map<string, { selected: string[], excluded: string[], favorites?: string, groups?: string }>} each list's tag filters */
    const filters = new Map();
    for (const [field, value] of Object.entries(overrides)) {
        if (value === undefined) continue;
        const backend = OLD_TEXT_URL.exec(field)?.[1];
        const filter = OLD_TAG_FILTER.exec(field);
        const view = viewNow(field, value);
        if (field.startsWith(ORDER_NAMES)) orders.push({ name: field.slice(ORDER_NAMES.length), value });
        else if (field.startsWith(ON)) switches.push({ name: field.slice(ON.length), value });
        else if (backend !== undefined) {
            if (typeof value === 'string' && value !== '') urls[backend] = value;
        } else if (field.startsWith(OLD_GREETING) && greetings) greetings(field.slice(OLD_GREETING.length), value);
        else if (KOBOLD_CHOICES.includes(field)) {
            if (field === 'preset_settings' && Object.hasOwn(overrides, 'kai_settings.preset_settings')) continue;
            if (value === 'gui') values.push({ set: nameIs(KOBOLD_GUI), aspect: VALUE, value: true });
            else if (typeof value === 'string' && value !== '') {
                const key = koboldPresets.get(value);
                if (key === undefined) count(missingKobold, value);
                else switched.push(switchStatement(key));
                values.push({ set: nameIs(KOBOLD_GUI), aspect: VALUE, value: false });
            }
        } else if (RETIRED.includes(field)) count(retired, field);
        else if (filter) {
            const [, list, tag, actionable] = filter;
            const name = TAG_FILTERS[/** @type {keyof typeof TAG_FILTERS} */ (list)];
            const kept = filters.get(name) ?? { selected: [], excluded: [] };
            filters.set(name, kept);
            const state = value === 'SELECTED' || value === 'EXCLUDED' ? value : undefined;
            if (state && tag !== undefined) kept[state === 'SELECTED' ? 'selected' : 'excluded'].push(tag);
            if (state && actionable !== undefined) kept[actionable === 'FAV' ? 'favorites' : 'groups'] = state;
        } else if (view !== undefined) {
            if (view !== null) values.push({ set: nameIs(view.name), aspect: VALUE, value: view.value });
        } else values.push({ set: nameIs(nameNow(field)), aspect: VALUE, value });
    }
    for (const [name, kept] of filters) {
        if (kept.selected.length || kept.excluded.length || kept.favorites || kept.groups) values.push({ set: nameIs(name), aspect: VALUE, value: kept });
    }
    if (Object.keys(urls).length) values.push(...serversOf(urls));
    const bySpecificity = (/** @type {{ name: string }} */ a, /** @type {{ name: string }} */ b) => rankOf(b.name) - rankOf(a.name);
    orders.sort(bySpecificity);
    switches.sort(bySpecificity);
    const settable = (/** @type {{ name: string }} */ { name }) => {
        if (/^connection\/text\/[^/]+\/(url)?$/.test(name)) count(backendSwitches, name);
        if (predicateOf(name) !== null) return true;
        count(unconverted, name);
        return false;
    };
    /** @type {Statement[]} */
    const out = [...switched, ...values, ...orders.filter(settable).map(({ name, value }) => ({ set: /** @type {import('../src/settings-cascade.js').Predicate} */ (predicateOf(name)), aspect: ORDER, value }))];
    const kept = switches.filter(settable);
    kept.forEach(({ name, value }, i) => {
        if (!value || typeof value !== 'object' || Array.isArray(value)) return;
        const closer = kept.slice(0, i).filter(other => rankOf(other.name) > rankOf(name)).map(other => /** @type {import('../src/settings-cascade.js').Predicate} */ (predicateOf(other.name)));
        const own = /** @type {import('../src/settings-cascade.js').Predicate} */ (predicateOf(name));
        const set = closer.length ? { and: [own, { not: closer.length === 1 ? closer[0] : { or: closer } }] } : own;
        for (const [id, on] of Object.entries(value)) if (typeof on === 'boolean') out.push({ set, aspect: onAspect(id), value: on });
    });
    return listNow(out, label);
}

/**
 * @param {{ field: number | string, text?: string, json?: string }} v
 */
const valueOf = v => (v.text !== undefined ? v.text : JSON.parse(/** @type {string} */ (v.json)));

/**
 * The entities of a type, page by page.
 * @param {any} lib
 * @param {number} type
 */
async function* entitiesOf(lib, type) {
    /** @type {string | null} */
    let after = null;
    for (;;) {
        const { entities, more } = await lib.store.libraryOfType(type, after, PAGE);
        for (const entity of await lib.entities(entities.map((/** @type {{ id: bigint }} */ e) => e.id))) if (entity) yield entity;
        if (!more || entities.length === 0) return;
        after = entities[entities.length - 1].key;
    }
}

/**
 * Commits one entity's changes: each field set to a JSON value, or deleted when undefined.
 * @param {any} lib
 * @param {any} entity
 * @param {[string, unknown][]} changes
 * @param {string} label
 */
async function write(lib, entity, changes, label) {
    if (!changes.length) return;
    console.log(`  ${label}: ${changes.map(([field, value]) => (value === undefined ? `-${field}` : `${field} (${Array.isArray(value) ? `${value.length} statements` : 'set'})`)).join(', ')}`);
    if (dry) return;
    /** @type {object[]} */
    const records = [];
    const writes = historyWrites(await lib.stamper(null, records));
    for (const [field, value] of changes) {
        const was = entity.values.find((/** @type {{ field: unknown }} */ v) => v.field === field);
        if (value === undefined) records.push(...basedOn(entity, writes.delete(entity.id, field)));
        else records.push(...basedOn(entity, writes.json(entity.id, field, JSON.stringify(value), was?.json)));
    }
    await lib.store.commit(records);
}

/**
 * A field holding a place's statements, as it is to be: an overrides map converted, a list as it is.
 * @param {string | undefined} json
 * @param {Parameters<typeof statementsOf>[1]} [how]
 * @returns {Statement[] | null} null when it needs no change
 */
function convertedPlace(json, how) {
    if (json === undefined) return null;
    const stored = JSON.parse(json);
    if (Array.isArray(stored)) {
        const now = listNow(stored, how?.label ?? 'a place');
        return sameList(now, stored) ? null : now;
    }
    return statementsOf(stored?.overrides && typeof stored.overrides === 'object' ? stored.overrides : {}, how);
}

/**
 * The names of the presets there are.
 * @param {any} lib
 * @returns {Promise<Set<string>>}
 */
async function presetNames(lib) {
    const names = new Set();
    for await (const preset of entitiesOf(lib, TYPE.preset)) {
        const name = preset.values.find((/** @type {{ field: unknown }} */ v) => v.field === 'name');
        names.add(name ? String(valueOf(name)) : preset.key);
    }
    return names;
}

/**
 * The user's backends' servers as presets, one per backend; the statement switching on the backend in use's (the one
 * the user states, else the default) is returned.
 * @param {Record<string, string>} urls by backend
 * @param {Record<string, unknown>} overrides the user's map
 * @returns {Statement[]}
 */
function userServers(urls, overrides) {
    const source = overrides[TEXT_SOURCE] ?? schemaOf(TEXT_SOURCE)?.default;
    /** @type {Statement[]} */
    const out = [];
    for (const [type, url] of Object.entries(urls)) {
        const key = serverPreset(type, url, `preset:server:${type}`);
        if (type === source) {
            out.push(switchStatement(key));
            console.log(`  preset ${key} switched on at the user, the backend in use's`);
        }
    }
    return out;
}

/**
 * The KoboldAI presets, by name.
 * @param {any} lib
 * @param {Map<string, Statement[]>} presets each preset's statements as converted, by key
 * @returns {Promise<Map<string, string>>}
 */
async function koboldPresetsOf(lib, presets) {
    const out = new Map();
    for await (const preset of entitiesOf(lib, TYPE.preset)) {
        if (!holdsSection('preset.kobold', singlesOf({ statements: presets.get(preset.key) ?? [] }))) continue;
        const found = preset.values.find((/** @type {{ field: unknown }} */ v) => v.field === 'name');
        const name = found ? String(valueOf(found)) : preset.key;
        out.set(name, preset.key);
        // A file's name other kinds' files had too was told apart by its kind's label (`presetsFromFiles`).
        const plain = name.replace(/ \(KoboldAI\)( \d+)?$/, '');
        if (plain !== name && !out.has(plain)) out.set(plain, preset.key);
    }
    return out;
}

/**
 * A list as the settings are now: a statement of a removed setting's value left out, and one naming a setting by the
 * page's path of it (as the app named one it held no setting of, at the user's level alone, before the setting was
 * declared) renamed to the setting.
 * @param {Statement[]} statements
 * @param {string} label
 * @returns {Statement[]}
 */
function listNow(statements, label) {
    /** @type {string[]} */
    const renamed = [];
    const out = statements.flatMap((statement) => {
        const name = singleOf(statement);
        if (name !== undefined && REMOVED.has(name)) {
            count(removedNames, name);
            return [];
        }
        const now = name === undefined || schemaOf(name) !== undefined ? undefined : settingAtPage(name);
        if (now === undefined) return [statement];
        renamed.push(`${name} -> ${now}`);
        return [{ ...statement, set: nameIs(now) }];
    });
    if (renamed.length) console.log(`  ${label}: renamed ${renamed.join(', ')}`);
    return out;
}

/** Whether two lists are the same. */
const sameList = (/** @type {unknown} */ a, /** @type {unknown} */ b) => JSON.stringify(a) === JSON.stringify(b);

/**
 * The statements without those of one setting's value alone that the presets the statements switch on give already:
 * stated, they would hide what another preset switched on gives.
 * @param {Statement[]} statements
 * @param {Map<string, Statement[]>} presets each preset's statements, by key
 * @param {string} label
 * @returns {Statement[]}
 */
function withoutGiven(statements, presets, label) {
    const catalog = catalogOf(key => presets.get(key));
    const places = [{ level: 'user', statements: statements.filter(statement => singleOf(statement) === undefined) }];
    /** @type {string[]} */
    const dropped = [];
    const kept = statements.filter(statement => {
        const id = singleOf(statement);
        if (id === undefined) return true;
        const resolved = resolveField(places, id, catalog);
        const given = resolved.level === PRESET_LEVEL && JSON.stringify(resolved.value) === JSON.stringify(statement.value);
        if (given) dropped.push(id);
        return !given;
    });
    if (dropped.length) console.log(`  ${label}: ${dropped.length} value(s) a preset switched on gives left out: ${dropped.join(', ')}`);
    return kept;
}

/**
 * @param {any} lib
 * @param {string} handle
 * @param {Map<string, Statement[]>} presets each preset's statements as converted, by key
 */
async function convertUser(lib, handle, presets) {
    const user = await lib.entity(TYPE.user, handle);
    if (!user) return;
    /** @type {Record<string, unknown>} */
    const overrides = {};
    /** @type {[string, unknown][]} */
    const changes = [];
    for (const v of user.values) {
        if (typeof v.field !== 'string' || !v.field.startsWith(OVERRIDE)) continue;
        overrides[v.field.slice(OVERRIDE.length)] = valueOf(v);
        changes.push([v.field, undefined]);
    }
    const orphansValue = user.values.find((/** @type {{ field: unknown }} */ v) => v.field === 's:orphans');
    if (orphansValue) {
        const orphans = valueOf(orphansValue);
        let touched = false;
        for (const orphan of Array.isArray(orphans) ? orphans : []) {
            const settings = orphan?.says?.settings;
            if (settings && !Array.isArray(settings.statements)) {
                orphan.says.settings = { statements: statementsOf(settings.overrides ?? {}) };
                touched = true;
            }
        }
        if (touched) changes.push(['s:orphans', orphans]);
    }
    const had = user.values.find((/** @type {{ field: unknown }} */ v) => v.field === SETTINGS_FIELD);
    /** @type {Statement[]} */
    const since = had ? listNow(valueOf(had), `user ${handle}`) : [];
    if (changes.some(([field]) => field.startsWith(OVERRIDE))) {
        /** @type {Record<string, string>} */
        let urls = {};
        const listed = statementsOf(overrides, { label: `user ${handle}`, servers: found => ((urls = found), []) });
        // The switch of the backend in use's server goes first, as an import puts the switches of what it selects.
        const converted = withoutGiven([...(Object.keys(urls).length ? userServers(urls, overrides) : []), ...listed], presets, `user ${handle}`);
        // Statements made since the app read lists are newer than the map, so they go first.
        const statements = changed(converted, { put: since });
        changes.push([SETTINGS_FIELD, statements.length ? statements : undefined]);
    } else if (had && !sameList(since, valueOf(had))) changes.push([SETTINGS_FIELD, since]);
    await write(lib, user, changes.filter(([field, value]) => value !== undefined || user.values.some((/** @type {{ field: unknown }} */ v) => v.field === field)), `user ${handle}`);
}

/**
 * @param {any} lib
 * @returns {Promise<Map<string, Statement[]>>} each preset's statements as converted (or as they were), by key
 */
async function convertPresets(lib) {
    /** @type {any[]} */
    const all = [];
    for await (const preset of entitiesOf(lib, TYPE.preset)) all.push(preset);
    /** @type {Map<string, Statement[]>} */
    const out = new Map();
    for (const preset of all) {
        const had = preset.values.find((/** @type {{ field: unknown }} */ v) => v.field === PRESET_STATEMENTS);
        /** @type {Record<string, unknown>} */
        const overrides = {};
        /** @type {[string, unknown][]} */
        const changes = [];
        for (const v of preset.values) {
            if (typeof v.field !== 'string' || !v.field.startsWith(OVERRIDE)) continue;
            overrides[v.field.slice(OVERRIDE.length)] = valueOf(v);
            changes.push([v.field, undefined]);
        }
        const overridden = changes.length > 0;
        /** @type {Statement[]} */
        let statements = had ? listNow(valueOf(had), `preset ${preset.key}`) : [];
        if (overridden) statements = changed(statementsOf(overrides, { label: `preset ${preset.key}` }), { put: statements });
        // A KoboldAI preset turns KoboldAI's own settings off, as an import of its file states.
        const singles = singlesOf({ statements });
        if (holdsSection('preset.kobold', singles) && !Object.hasOwn(singles, KOBOLD_GUI)) {
            statements = changed(statements, { set: { [KOBOLD_GUI]: false } });
            console.log(`  preset ${preset.key}: a KoboldAI preset, states ${KOBOLD_GUI} off`);
        }
        out.set(preset.key, statements);
        const unchanged = had ? sameList(statements, valueOf(had)) : statements.length === 0;
        if (!overridden && unchanged) continue;
        if (!unchanged) changes.push([PRESET_STATEMENTS, statements]);
        await write(lib, preset, changes, `preset ${preset.key}`);
    }
    return out;
}

/**
 * The places stored on entities: tabs, devices and worlds, characters and groups (in `stmt:settings`), and bookmarks.
 * @param {any} lib
 */
async function convertPlaces(lib) {
    /** The greeting each tab showed for a character, by avatar. @type {Map<string, { tab: string, version: bigint, value: unknown }[]>} */
    const shown = new Map();
    /** @type {Map<string, Statement[]>} each character's statements as converted, for the greeting to join */
    const characters = new Map();
    for (const [type, kind] of /** @type {const} */ ([[TYPE.tabView, 'tab'], [TYPE.device, 'device'], [TYPE.book, 'world'], [TYPE.character, 'character'], [TYPE.group, 'group']])) {
        for await (const entity of entitiesOf(lib, type)) {
            const label = `${kind} ${entity.key}`;
            const greetings = type === TYPE.tabView
                ? (/** @type {string} */ avatar, /** @type {unknown} */ value) => shown.set(avatar, [...(shown.get(avatar) ?? []), { tab: entity.key, version: entity.version, value }])
                : undefined;
            const json = entity.values.find((/** @type {{ field: unknown }} */ v) => v.field === PLACE_FIELD)?.json;
            const statements = convertedPlace(json, { label, greetings });
            if (type === TYPE.character) characters.set(entity.key, statements ?? (json === undefined ? [] : JSON.parse(json)));
            if (statements) await write(lib, entity, [[PLACE_FIELD, statements.length ? statements : undefined]], label);
        }
    }
    await convertGreetings(lib, shown, characters);
    for await (const marks of entitiesOf(lib, TYPE.bookmarkSettings)) {
        /** @type {[string, unknown][]} */
        const changes = [];
        for (const v of marks.values) {
            if (typeof v.field !== 'string' || !v.field.startsWith(BOOKMARK_FIELD)) continue;
            const statements = convertedPlace(v.json);
            if (statements) changes.push([v.field, statements.length ? statements : undefined]);
        }
        await write(lib, marks, changes, `bookmarks of tree ${marks.key}`);
    }
}

/**
 * The greeting the tabs showed for each character, stated at the character: the one of the tab changed last, with that
 * tab as the session its later moves are ordered in.
 * @param {any} lib
 * @param {Map<string, { tab: string, version: bigint, value: unknown }[]>} shown
 * @param {Map<string, Statement[]>} characters each character's statements, as converted
 */
async function convertGreetings(lib, shown, characters) {
    for (const [avatar, tabs] of shown) {
        const character = await lib.entity(TYPE.character, avatar);
        if (!character) {
            console.warn(`  the greeting ${tabs.length} tab(s) showed for ${avatar}, which is no character, left out`);
            continue;
        }
        const last = tabs.reduce((a, b) => (b.version > a.version ? b : a));
        const value = /** @type {any} */ (last.value);
        if (!value || !Number.isInteger(value.id) || !Number.isSafeInteger(value.order)) continue;
        if (new Set(tabs.map(t => JSON.stringify(/** @type {any} */ (t.value)?.id))).size > 1) console.warn(`  character ${avatar}: the tabs showed other greetings; the one tab ${last.tab} changed last showed is kept`);
        const had = characters.get(avatar) ?? [];
        if (singlesOf({ statements: had })[GREETING] !== undefined) continue;
        const statements = changed(had, { put: [{ set: nameIs(GREETING), aspect: VALUE, value: { id: value.id, order: value.order, session: last.tab } }] });
        await write(lib, character, [[PLACE_FIELD, statements]], `character ${avatar}, the greeting shown`);
    }
}

/**
 * A place's own chat statements in either former shape, as one list: a statement of one setting's value at
 * `setting:<name>`, an `on/…` or `order/…` map at `setting:on/<name>` or `setting:order/<name>` (before statement
 * lists), and the list at `setting:` (since). One setting's values first, then the orders and switches, then the list,
 * as they were read. A map at a message replaced the one above it, so an id the map above switches and this one
 * doesn't is switched as it is by default: a level on, a preset off.
 * @param {Record<string, unknown>} own each `setting:` key the place itself states, without the prefix, to its value
 * @param {Map<string, unknown>} above the state above the place, by key; empty at the root
 * @returns {Statement[]}
 */
function chatListOf(own, above) {
    const { '': list, ...rest } = own;
    const out = statementsOf(rest);
    for (const [name, map] of Object.entries(rest)) {
        if (!name.startsWith(ON) || !map || typeof map !== 'object') continue;
        const was = above.get(`${CHAT_SETTING}${name}`);
        const set = predicateOf(name.slice(ON.length));
        if (set === null || !was || typeof was !== 'object') continue;
        for (const id of Object.keys(was)) {
            if (!Object.hasOwn(map, id)) out.push({ set, aspect: onAspect(id), value: !id.startsWith(`${PRESET_LEVEL}:`) });
        }
    }
    return [...out, ...(Array.isArray(list) ? list : [])];
}

/**
 * The statements in a chat's state, former and current, by key.
 * @param {{ field: string, json: string }[]} state
 * @returns {Map<string, unknown>}
 */
const stateMap = state => new Map(state.filter(e => e.field.startsWith(CHAT_SETTING) || e.field.startsWith(CHAT_STATEMENTS)).map(e => [e.field, JSON.parse(e.json)]));

/**
 * Each chat's statements in either former shape (`chatListOf`), at its root and at each message stating one, as the
 * list the app reads there now: the root's at `stmt:settings`, a message's own at `stmt:settings:<message>`. A list the
 * app wrote there since goes first, as it is newer. The former keys are taken back: unset at the root, reverted at a
 * message.
 * @param {any} store the user's store: `lib` and `chats`
 */
async function convertChats(store) {
    const { lib, chats } = store;
    const actor = { user: store.handle, session: null };
    const isOld = (/** @type {unknown} */ key) => typeof key === 'string' && key.startsWith(CHAT_SETTING);
    for (const type of [TYPE.character, TYPE.group]) {
        for await (const owner of entitiesOf(lib, type)) {
            const tree = owner.id;
            /** @type {{ at: bigint | null, key: string | null, list: Statement[], taken: string[] }[]} */
            const found = [];
            const root = stateMap(await lib.store.chatQuery('state', { tree }));
            const rootOwn = Object.fromEntries([...root].filter(([field]) => isOld(field)).map(([field, value]) => [field.slice(CHAT_SETTING.length), value]));
            const rootSince = root.get(CHAT_STATEMENTS);
            const rootNow = Array.isArray(rootSince) ? listNow(rootSince, `chat of ${owner.key}`) : [];
            if (Object.keys(rootOwn).length) {
                found.push({ at: null, key: null, list: changed(chatListOf(rootOwn, new Map()), { put: rootNow }), taken: Object.keys(rootOwn).map(name => `${CHAT_SETTING}${name}`) });
            } else if (Array.isArray(rootSince) && !sameList(rootNow, rootSince)) found.push({ at: null, key: null, list: rootNow, taken: [] });
            /** @type {(bigint | null)[]} */
            const queue = [null];
            while (queue.length) {
                const parent = queue.shift() ?? null;
                for (const message of await chats.children(tree, parent)) {
                    queue.push(message);
                    const changedKeys = new Set((await lib.store.chatQuery('activeChanges', { message })).map((/** @type {{ key: unknown }} */ c) => c.key));
                    const keys = [...changedKeys].filter(isOld);
                    const listed = changedKeys.has(chatStatementsAt(message));
                    if (!keys.length && !listed) continue;
                    const here = stateMap(await lib.store.chatQuery('state', { tree, at: message }));
                    const since = here.get(chatStatementsAt(message));
                    const sinceNow = Array.isArray(since) ? listNow(since, `chat of ${owner.key}`) : [];
                    if (!keys.length) {
                        if (Array.isArray(since) && !sameList(sinceNow, since)) found.push({ at: message, key: chats.externalId((await chats.stored([message])).get(message)), list: sinceNow, taken: [] });
                        continue;
                    }
                    const above = parent === null ? root : stateMap(await lib.store.chatQuery('state', { tree, at: parent }));
                    /** @type {Record<string, unknown>} */
                    const own = {};
                    for (const key of keys) {
                        if (here.has(key)) own[key.slice(CHAT_SETTING.length)] = here.get(key);
                        else console.warn(`  chat of ${owner.key}: a message takes ${key} back for what is under it, which a statement list can't say; left out`);
                    }
                    const stored = await chats.stored([message]);
                    found.push({ at: message, key: chats.externalId(stored.get(message)), list: changed(chatListOf(own, above), { put: sinceNow }), taken: keys });
                }
            }
            for (const { at, key, list, taken } of found) {
                const field = at === null ? CHAT_STATEMENTS : chatStatementsAt(at);
                console.log(`  chat of ${owner.key}${at === null ? ', at its root' : `, at message ${key}`}: ${list.length} statements at ${field}${taken.length ? `, taking back ${taken.join(', ')}` : ''}`);
                if (dry) continue;
                const set = list.length ? { [field]: list } : {};
                const unset = [...(at === null ? taken : []), ...(list.length ? [] : [field])];
                const done = await chats.mergeMetadata({ tree, at: key, set, unset, actor });
                if (!done.ok) throw new Error(`the chat of ${owner.key} wasn't converted: ${done.reason}`);
                if (key !== null && taken.length) {
                    const reverted = await chats.revertStatements({ tree, at: key, keys: taken, actor });
                    if (!reverted.ok) throw new Error(`the chat of ${owner.key} wasn't converted: ${reverted.reason}`);
                }
            }
        }
    }
}

setStoreEngine(() => loadEngine().binding);
const handles = (args.user ? [args.user] : fs.readdirSync(dataRoot, { withFileTypes: true }).filter(d => d.isDirectory()).map(d => d.name))
    .filter(handle => fs.existsSync(path.join(dataRoot, handle, STORE_DIR)))
    .sort();
if (!handles.length) {
    console.error(`No user folder under ${dataRoot} holds a ${STORE_DIR}/ folder.`);
    process.exit(1);
}
const holders = processesHolding(handles.map(handle => fs.realpathSync(path.join(dataRoot, handle, STORE_DIR))));
if (holders?.length) {
    console.error(`The stores are open in another process (${holders.join(', ')}); stop the server first.`);
    process.exit(1);
}
try {
    for (const handle of handles) {
        console.log(`${handle}${dry ? ' (dry run)' : ''}`);
        const store = await userStore({ root: path.join(dataRoot, handle) }, handle);
        servers = { handle, taken: await presetNames(store.lib), keys: new Map(), drafts: [] };
        const presets = await convertPresets(store.lib);
        koboldPresets = await koboldPresetsOf(store.lib, presets);
        await convertUser(store.lib, handle, presets);
        await convertPlaces(store.lib);
        await convertChats(store);
        if (!dry) await writeDrafts(store.lib, servers.drafts);
    }
    for (const [name, count] of unconverted) console.warn(`No setting's name begins with ${JSON.stringify(name)}; ${count} statement(s) of it left out.`);
    for (const [name, count] of missingKobold) console.warn(`The KoboldAI preset ${JSON.stringify(name)} was chosen, which is no preset; ${count} choice(s) of it left out (KoboldAI's own settings stated off).`);
    for (const [name, count] of removedNames) console.warn(`${JSON.stringify(name)} is a setting removed; ${count} statement(s) of it left out.`);
    for (const [name, count] of retired) console.warn(`${JSON.stringify(name)} held a section's choice, which presets switched on replace; ${count} statement(s) of it left out.`);
    for (const [name, count] of backendSwitches) console.warn(`${JSON.stringify(`on/${name}`)} switched one backend's settings; ${count} statement(s) of it now switch the one server setting, ${TEXT_URL}, too.`);
    for (const [name, count] of unknownNames) console.warn(`${JSON.stringify(name)} is no setting's name, nor the page's path of one; ${count} statement(s) of it kept as they were.`);
} finally {
    await closeUserStores();
}
