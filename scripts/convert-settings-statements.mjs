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
world, bookmark and chat. --dry-run prints what would change and writes nothing. Run it with the server stopped.`;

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
const { CHAT_SETTING, CHAT_STATEMENTS, STATEMENT_PREFIX, TYPE } = await import('../src/library-codes.js');
const { basedOn, historyWrites } = await import('../src/entity-values.js');
const { BOOKMARK_FIELD, PLACE_FIELD } = await import('../src/settings-places.js');
const { ORDER, VALUE, changed, nameIs, onAspect } = await import('../src/settings-cascade.js');
const { processesHolding } = await import('../src/store-processes.js');

/** @typedef {import('../src/settings-cascade.js').Statement} Statement */

const ON = 'on/';
const ORDER_NAMES = 'order/';
const OVERRIDE = 'o:';
const SETTINGS_FIELD = `${STATEMENT_PREFIX}settings`;
const PRESET_STATEMENTS = 'statements';
const PAGE = 500;

/**
 * The settings an old `on/…` or `order/…` name was about: `''` every setting, a name ending in `/` every setting under
 * that prefix, else the one setting. Predicates have no prefix test: a prefix becomes the settings whose name contains
 * it, which takes in a name holding it past its start too.
 * @param {string} name what follows `on/` or `order/`
 * @returns {import('../src/settings-cascade.js').Predicate}
 */
function predicateOf(name) {
    if (name === '') return true;
    return name.endsWith('/') ? { key: 'name', contains: name } : nameIs(name);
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
    /** @type {Statement[]} */
    const out = [...values, ...orders.map(({ name, value }) => ({ set: predicateOf(name), aspect: ORDER, value }))];
    switches.forEach(({ name, value }, i) => {
        if (!value || typeof value !== 'object' || Array.isArray(value)) return;
        const closer = switches.slice(0, i).filter(other => rankOf(other.name) > rankOf(name)).map(other => predicateOf(other.name));
        const own = predicateOf(name);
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
 * A chat's `on/…` and `order/…` statements, at its root and at each message stating one: there, the chat's statements
 * of other than one setting's value become the list at `setting:`, made of every one the state there holds (those
 * stated above included, as the list at a message replaces the one above it), and the message's own are taken back.
 * @param {any} store the user's store: `lib` and `chats`
 */
async function convertChats(store) {
    const { lib, chats } = store;
    const actor = { user: store.handle, session: null };
    const isOld = (/** @type {unknown} */ key) => typeof key === 'string' && (key.startsWith(`${CHAT_SETTING}${ON}`) || key.startsWith(`${CHAT_SETTING}${ORDER_NAMES}`));
    /**
     * @param {{ field: string, json: string }[]} state
     */
    const listOf = state => statementsOf(Object.fromEntries(state.filter(e => isOld(e.field)).map(e => [e.field.slice(CHAT_SETTING.length), JSON.parse(e.json)])));
    for (const type of [TYPE.character, TYPE.group]) {
        for await (const owner of entitiesOf(lib, type)) {
            const tree = owner.id;
            /** @type {{ at: bigint | null, key: string | null, list: Statement[], taken: string[] }[]} */
            const found = [];
            const root = await lib.store.chatQuery('state', { tree });
            if (root.some((/** @type {{ field: string }} */ e) => isOld(e.field))) {
                found.push({ at: null, key: null, list: listOf(root), taken: root.filter((/** @type {{ field: string }} */ e) => isOld(e.field)).map((/** @type {{ field: string }} */ e) => e.field) });
            }
            /** @type {(bigint | null)[]} */
            const queue = [null];
            while (queue.length) {
                for (const message of await chats.children(tree, queue.shift() ?? null)) {
                    queue.push(message);
                    const own = (await lib.store.chatQuery('activeChanges', { message })).filter((/** @type {{ key: unknown }} */ c) => isOld(c.key));
                    if (!own.length) continue;
                    const stored = await chats.stored([message]);
                    const key = chats.externalId(stored.get(message));
                    found.push({ at: message, key, list: listOf(await lib.store.chatQuery('state', { tree, at: message })), taken: own.map((/** @type {{ key: string }} */ c) => c.key) });
                }
            }
            for (const { at, key, list, taken } of found) {
                console.log(`  chat of ${owner.key}${at === null ? ', at its root' : `, at message ${key}`}: ${list.length} statements at ${JSON.stringify(CHAT_STATEMENTS)}, taking back ${taken.join(', ')}`);
                if (dry) continue;
                const done = await chats.mergeMetadata({ tree, at: key, set: { [CHAT_STATEMENTS]: list }, unset: at === null ? taken : [], actor });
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
} finally {
    await closeUserStores();
}
