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
the app now reads them. --dry-run prints what would change and writes nothing. Run it with the server stopped.`;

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
const { ORDER, PRESET_LEVEL, VALUE, changed, nameIs, onAspect } = await import('../src/settings-cascade.js');
const { VIEW_SETTINGS } = await import('../public/scripts/setting-schemas.js');
const { SECTIONS } = await import('../src/settings-model/presets.js');
const { processesHolding } = await import('../src/store-processes.js');

/** @typedef {import('../src/settings-cascade.js').Statement} Statement */

const ON = 'on/';
const ORDER_NAMES = 'order/';
const OVERRIDE = 'o:';
const SETTINGS_FIELD = `${STATEMENT_PREFIX}settings`;
const PRESET_STATEMENTS = 'statements';
const PAGE = 500;

/** Each old name prefix the app grouped settings by, as the metadata the schema now gives them. */
const PREFIX_SETS = new Map([
    ['view/', VIEW_SETTINGS],
    ['connection/', { has: 'connection' }],
    ['regex/', { has: 'regex' }],
    ...SECTIONS.map(section => /** @type {[string, import('../src/settings-cascade.js').Predicate]} */ ([`${section}/`, { key: 'sections', contains: section }])),
]);

/** The prefixes no set could be made of, each with how many statements of it were left out; reported at the end. */
/** @type {Map<string, number>} */
const unconverted = new Map();

/**
 * The settings an old `on/…` or `order/…` name was about: `''` every setting, a name ending in `/` every setting under
 * that prefix, else the one setting. A prefix is the metadata it grouped by (`PREFIX_SETS`; `connection/<part>/` and
 * `connection/<part>/<source>/` the connection settings of that part and source); null for any other prefix.
 * @param {string} name what follows `on/` or `order/`
 * @returns {import('../src/settings-cascade.js').Predicate | null}
 */
function predicateOf(name) {
    if (name === '') return true;
    if (!name.endsWith('/')) return nameIs(name);
    const known = PREFIX_SETS.get(name);
    if (known) return known;
    const [top, part, source, ...rest] = name.slice(0, -1).split('/');
    if (top !== 'connection' || part === undefined || rest.length) return null;
    const ofPart = { key: 'connection', equals: part };
    return source === undefined ? ofPart : { and: [ofPart, { key: 'source', equals: source }] };
}

/**
 * How specific an old name was: the cascade read a place's `<name>`, then its prefixes, longest first, then `''`.
 * @param {string} name
 */
const rankOf = name => (name === '' ? 0 : name.endsWith('/') ? name.length : Number.MAX_SAFE_INTEGER);

/**
 * A place's overrides map as statements: each value its setting's own statement, in the map's order, then each
 * `order/…` and `on/…` as statements of the settings it named, the most specific first. A place read only its most
 * specific `on/…` map for a setting, so each switch of a less specific one leaves out the settings a more specific one
 * names; the switches of one map keep its order, which is the order its presets are read in.
 * @param {Record<string, unknown>} overrides
 * @returns {Statement[]}
 */
function statementsOf(overrides) {
    /** @type {Statement[]} */
    const values = [];
    /** @type {{ name: string, value: unknown }[]} */
    const orders = [];
    /** @type {{ name: string, value: unknown }[]} */
    const switches = [];
    for (const [field, value] of Object.entries(overrides)) {
        if (value === undefined) continue;
        if (field.startsWith(ORDER_NAMES)) orders.push({ name: field.slice(ORDER_NAMES.length), value });
        else if (field.startsWith(ON)) switches.push({ name: field.slice(ON.length), value });
        else values.push({ set: nameIs(field), aspect: VALUE, value });
    }
    const bySpecificity = (/** @type {{ name: string }} */ a, /** @type {{ name: string }} */ b) => rankOf(b.name) - rankOf(a.name);
    orders.sort(bySpecificity);
    switches.sort(bySpecificity);
    const settable = (/** @type {{ name: string }} */ { name }) => {
        if (predicateOf(name) !== null) return true;
        unconverted.set(name, (unconverted.get(name) ?? 0) + 1);
        return false;
    };
    /** @type {Statement[]} */
    const out = [...values, ...orders.filter(settable).map(({ name, value }) => ({ set: /** @type {import('../src/settings-cascade.js').Predicate} */ (predicateOf(name)), aspect: ORDER, value }))];
    const kept = switches.filter(settable);
    kept.forEach(({ name, value }, i) => {
        if (!value || typeof value !== 'object' || Array.isArray(value)) return;
        const closer = kept.slice(0, i).filter(other => rankOf(other.name) > rankOf(name)).map(other => /** @type {import('../src/settings-cascade.js').Predicate} */ (predicateOf(other.name)));
        const own = /** @type {import('../src/settings-cascade.js').Predicate} */ (predicateOf(name));
        const set = closer.length ? { and: [own, { not: closer.length === 1 ? closer[0] : { or: closer } }] } : own;
        for (const [id, on] of Object.entries(value)) if (typeof on === 'boolean') out.push({ set, aspect: onAspect(id), value: on });
    });
    return out;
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
 * @returns {Statement[] | null} null when it needs no change
 */
function convertedPlace(json) {
    if (json === undefined) return null;
    const stored = JSON.parse(json);
    if (Array.isArray(stored)) return null;
    return statementsOf(stored?.overrides && typeof stored.overrides === 'object' ? stored.overrides : {});
}

/**
 * @param {any} lib
 * @param {string} handle
 */
async function convertUser(lib, handle) {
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
    if (changes.some(([field]) => field.startsWith(OVERRIDE))) {
        const had = user.values.find((/** @type {{ field: unknown }} */ v) => v.field === SETTINGS_FIELD);
        // Statements made since the app read lists are newer than the map, so they go first.
        const statements = changed(statementsOf(overrides), { put: had ? valueOf(had) : [] });
        changes.push([SETTINGS_FIELD, statements.length ? statements : undefined]);
    }
    await write(lib, user, changes.filter(([field, value]) => value !== undefined || user.values.some((/** @type {{ field: unknown }} */ v) => v.field === field)), `user ${handle}`);
}

/**
 * @param {any} lib
 */
async function convertPresets(lib) {
    for await (const preset of entitiesOf(lib, TYPE.preset)) {
        /** @type {Record<string, unknown>} */
        const overrides = {};
        /** @type {[string, unknown][]} */
        const changes = [];
        for (const v of preset.values) {
            if (typeof v.field !== 'string' || !v.field.startsWith(OVERRIDE)) continue;
            overrides[v.field.slice(OVERRIDE.length)] = valueOf(v);
            changes.push([v.field, undefined]);
        }
        if (!changes.length) continue;
        const had = preset.values.find((/** @type {{ field: unknown }} */ v) => v.field === PRESET_STATEMENTS);
        changes.push([PRESET_STATEMENTS, changed(statementsOf(overrides), { put: had ? valueOf(had) : [] })]);
        await write(lib, preset, changes, `preset ${preset.key}`);
    }
}

/**
 * The places stored on entities: tabs, devices and worlds, characters and groups (in `stmt:settings`), and bookmarks.
 * @param {any} lib
 */
async function convertPlaces(lib) {
    for (const [type, kind] of /** @type {const} */ ([[TYPE.tabView, 'tab'], [TYPE.device, 'device'], [TYPE.book, 'world'], [TYPE.character, 'character'], [TYPE.group, 'group']])) {
        for await (const entity of entitiesOf(lib, type)) {
            const statements = convertedPlace(entity.values.find((/** @type {{ field: unknown }} */ v) => v.field === PLACE_FIELD)?.json);
            if (statements) await write(lib, entity, [[PLACE_FIELD, statements.length ? statements : undefined]], `${kind} ${entity.key}`);
        }
    }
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
            if (Object.keys(rootOwn).length) {
                const since = root.get(CHAT_STATEMENTS);
                found.push({ at: null, key: null, list: changed(chatListOf(rootOwn, new Map()), { put: Array.isArray(since) ? since : [] }), taken: Object.keys(rootOwn).map(name => `${CHAT_SETTING}${name}`) });
            }
            /** @type {(bigint | null)[]} */
            const queue = [null];
            while (queue.length) {
                const parent = queue.shift() ?? null;
                for (const message of await chats.children(tree, parent)) {
                    queue.push(message);
                    const keys = [...new Set((await lib.store.chatQuery('activeChanges', { message })).map((/** @type {{ key: unknown }} */ c) => c.key).filter(isOld))];
                    if (!keys.length) continue;
                    const here = stateMap(await lib.store.chatQuery('state', { tree, at: message }));
                    const above = parent === null ? root : stateMap(await lib.store.chatQuery('state', { tree, at: parent }));
                    /** @type {Record<string, unknown>} */
                    const own = {};
                    for (const key of keys) {
                        if (here.has(key)) own[key.slice(CHAT_SETTING.length)] = here.get(key);
                        else console.warn(`  chat of ${owner.key}: a message takes ${key} back for what is under it, which a statement list can't say; left out`);
                    }
                    const stored = await chats.stored([message]);
                    const since = here.get(chatStatementsAt(message));
                    found.push({ at: message, key: chats.externalId(stored.get(message)), list: changed(chatListOf(own, above), { put: Array.isArray(since) ? since : [] }), taken: keys });
                }
            }
            for (const { at, key, list, taken } of found) {
                const field = at === null ? CHAT_STATEMENTS : chatStatementsAt(at);
                console.log(`  chat of ${owner.key}${at === null ? ', at its root' : `, at message ${key}`}: ${list.length} statements at ${field}, taking back ${taken.join(', ')}`);
                if (dry) continue;
                const set = list.length ? { [field]: list } : {};
                const done = await chats.mergeMetadata({ tree, at: key, set, unset: at === null ? taken : [], actor });
                if (!done.ok) throw new Error(`the chat of ${owner.key} wasn't converted: ${done.reason}`);
                if (key !== null) {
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
        await convertUser(store.lib, handle);
        await convertPresets(store.lib);
        await convertPlaces(store.lib);
        await convertChats(store);
    }
    for (const [name, count] of unconverted) console.warn(`The prefix ${JSON.stringify(name)} names no group of settings the schema has; ${count} statement(s) of it left out.`);
} finally {
    await closeUserStores();
}
