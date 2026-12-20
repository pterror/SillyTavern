#!/usr/bin/env node
// Read-only diagnostic: per user folder, every connection statement (connection/*) at the user level, in presets,
// at tabs, devices, books, characters, groups, bookmarks and chats; every theme statement (theme/*) at the same places
// but chats; the presets the user level switches on, in read order; the connection and theme settings the user level
// resolves to, with the place giving each; and upstream's theme settings (`originalTheme`), marking those the user
// level resolves to another value. Prints values except connection/secret, shown as (set) or "". Reads every user
// folder under data/ (ST_DATA_ROOT overrides, for tests). Stop the server first.
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const dataRoot = process.env.ST_DATA_ROOT ?? path.join(ROOT, 'data');
process.chdir(ROOT);

const { setConfigFilePath } = await import('../src/util.js');
setConfigFilePath(path.join(ROOT, 'default', 'config.yaml'));
const { loadEngine } = await import('../engine/load.js');
const { STORE_DIR } = await import('../src/user-stores.js');
const { LibraryEngine } = await import('../src/library-engine.js');
const { ChatEngine } = await import('../src/chat-engine.js');
const { libraryPeople } = await import('../src/chat-people.js');
const { CHAT_STATEMENTS, TYPE, chatStatementsAt } = await import('../src/library-codes.js');
const { ANY_SETTING, readAlong, resolveField, singleOf } = await import('../src/settings-cascade.js');
const { presetsIn } = await import('../src/settings-model/presets.js');
const { catalogOf } = await import('../src/settings-model/settings-compat.js');
const { readUserModel } = await import('../src/settings-model/user-store.js');
const { BOOKMARK_FIELD, DEVICE_FIELDS, PLACE_FIELD } = await import('../src/settings-places.js');
const { processesHolding } = await import('../src/store-processes.js');
const { CONNECTION_MODE, CONNECTION_MODEL, CONNECTION_SECRET, CONNECTION_TYPE, CONNECTION_URL } = await import('../public/scripts/settings.js');
const { UPSTREAM_FILES } = await import('../src/settings-model/upstream-files.js');
const { isAppDefault } = await import('../src/settings-model/settings-compat.js');
const { schemaOf } = await import('../public/scripts/setting-schemas.js');
const { originalTheme, sameThemeValue } = await import('./former-choices.mjs');

/** @typedef {import('../src/settings-cascade.js').Statement} Statement */

const PAGE = 500;
const SWITCH = 'on:preset:';
const PLACE_TYPES = [TYPE.tabView, TYPE.device, TYPE.book, TYPE.character, TYPE.group];
const TYPE_NAMES = new Map(Object.entries(TYPE).map(([name, code]) => [code, name]));
const CORE = [CONNECTION_TYPE, CONNECTION_MODE, CONNECTION_URL, CONNECTION_MODEL, CONNECTION_SECRET].map(setting => setting.name);
const THEME = Object.values(UPSTREAM_FILES.theme);
const PREFIXES = ['connection/', 'theme/'];

/** @param {any} v a stored value */
const valueOf = v => (v.text !== undefined ? v.text : v.json === undefined ? undefined : JSON.parse(v.json));
/** @param {any} entity @param {string} field */
const valueAt = (entity, field) => {
    const v = entity?.values.find((/** @type {any} */ value) => value.field === field);
    return v === undefined ? undefined : valueOf(v);
};
const q = (/** @type {unknown} */ s) => JSON.stringify(String(s));

/** @param {string} name @param {unknown} value */
function shown(name, value) {
    if (value && typeof value === 'object' && /** @type {any} */ (value).$default === true) return '(app default)';
    if (name === CONNECTION_SECRET.name) return value === '' ? '""' : value === undefined ? '(none)' : '(set)';
    if (typeof value === 'string') return value === '' || /[\n\r]/.test(value) ? JSON.stringify(value) : value;
    return JSON.stringify(value);
}

/**
 * Lines for `list`'s statements of settings named with one of `prefixes` and its preset switches, in list order.
 * @param {Statement[]} list
 * @param {(key: string) => string} nameOf
 * @param {string[]} [prefixes]
 */
function says(list, nameOf, prefixes = PREFIXES) {
    const out = [];
    for (const statement of list) {
        const name = singleOf(statement);
        const set = JSON.stringify(statement.set);
        if (name !== undefined && prefixes.some(prefix => name.startsWith(prefix))) out.push(`${name} ${shown(name, statement.value)}`);
        else if (name === undefined && prefixes.some(prefix => set.includes(`"${prefix}`))) out.push(`${statement.aspect} over ${set}`);
        if (typeof statement.aspect === 'string' && statement.aspect.startsWith(SWITCH)) {
            out.push(`switch ${statement.value === true ? 'on' : 'off'}${statement.set === true ? '' : ' (conditional)'} preset ${q(nameOf(statement.aspect.slice(SWITCH.length)))}`);
        }
    }
    return out;
}

/** @param {any} lib @param {number} type */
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
 * `each` of `items`, `size` at a time, results in order.
 * @template T, R
 * @param {T[]} items
 * @param {number} size
 * @param {(item: T) => Promise<R>} each
 * @returns {Promise<R[]>}
 */
async function batched(items, size, each) {
    /** @type {R[]} */
    const out = [];
    for (let at = 0; at < items.length; at += size) out.push(...await Promise.all(items.slice(at, at + size).map(each)));
    return out;
}

/**
 * A chat's statement lists: its root's, then its messages', breadth first. No query finds the messages holding a list,
 * so every message's active changes are read, a depth's together.
 * @param {any} store
 * @param {any} owner character or group entity
 * @returns {Promise<{ lists: { list: Statement[], label: string }[], messages: number }>}
 */
async function treeLists(store, owner) {
    const { lib, chats } = store;
    const tree = owner.id;
    const label = `chat ${q(owner.key)}`;
    const lists = [];
    let count = 0;
    const root = JSON.parse((await lib.store.chatQuery('state', { tree })).find((/** @type {any} */ e) => e.field === CHAT_STATEMENTS)?.json ?? 'null');
    if (Array.isArray(root)) lists.push({ list: root, label });
    /** @type {(bigint | null)[]} */
    let level = [null];
    while (level.length) {
        const messages = (await batched(level, 64, parent => chats.children(tree, parent))).flat();
        count += messages.length;
        const changes = await batched(messages, 64, message => lib.store.chatQuery('activeChanges', { message }));
        for (const [i, message] of messages.entries()) {
            const field = chatStatementsAt(message);
            if (!changes[i].some((/** @type {{ key: unknown }} */ c) => c.key === field)) continue;
            const list = JSON.parse((await lib.store.chatQuery('state', { tree, at: message })).find((/** @type {any} */ e) => e.field === field)?.json ?? 'null');
            if (Array.isArray(list)) lists.push({ list, label: `${label} message ${q(chats.externalId((await chats.stored([message])).get(message)))}` });
        }
        level = messages;
    }
    return { lists, messages: count };
}

/**
 * Every chat's statement lists, by character then group, and the number of chats and messages read.
 * @param {any} store
 */
async function chatLists(store) {
    const owners = [];
    for (const type of [TYPE.character, TYPE.group]) for await (const owner of entitiesOf(store.lib, type)) owners.push(owner);
    const read = await batched(owners, 8, owner => treeLists(store, owner));
    return { lists: read.flatMap(each => each.lists), chats: owners.length, messages: read.reduce((sum, each) => sum + each.messages, 0) };
}

/** @param {any} store @param {string} handle */
async function diagnose(store, handle) {
    const model = await readUserModel(store.lib, handle);
    if (!model) {
        console.log('no user entity');
        return;
    }
    const presets = model.entities.filter(e => e.type === TYPE.preset);
    const names = new Map(presets.map(e => [e.key, typeof e.values.name === 'string' ? e.values.name : e.key]));
    const nameOf = (/** @type {string} */ key) => names.get(key) ?? `missing ${key}`;
    const catalog = catalogOf(presetsIn(model.entities).statements);
    const user = { level: 'user', statements: model.user.statements };

    for (const line of says(model.user.statements, nameOf)) console.log(`user: ${line}`);
    const read = readAlong([user], ANY_SETTING, catalog).order.presets;
    for (const key of read) console.log(`user reads preset ${q(nameOf(key))}`);
    const original = originalTheme(path.join(dataRoot, handle));
    for (const name of [...CORE, ...THEME]) {
        const r = resolveField([user], name, catalog);
        const from = r.from !== 'override' ? r.from : r.level === 'user' ? 'user' : `preset ${q(nameOf(/** @type {string} */ (r.place)))}`;
        const value = isAppDefault(r.value) ? /** @type {any} */ (schemaOf(name))?.default : r.value;
        const differs = Object.hasOwn(original, name) && !sameThemeValue(value, original[name]) ? ' differs from upstream' : '';
        console.log(`resolved at user: ${name} ${shown(name, r.value)} from ${from}${differs}`);
    }
    for (const [name, value] of Object.entries(original)) console.log(`upstream: ${name} ${shown(name, value)}`);

    for (const preset of [...presets].sort((a, b) => Number(!read.includes(a.key)) - Number(!read.includes(b.key)))) {
        const lines = says(/** @type {Statement[]} */ (Array.isArray(preset.values.statements) ? preset.values.statements : []), nameOf);
        if (!lines.some(line => PREFIXES.some(prefix => line.startsWith(prefix))) && !read.includes(preset.key)) continue;
        for (const line of lines) console.log(`preset ${q(nameOf(preset.key))}: ${line}`);
    }

    const { lib } = store;
    for (const type of PLACE_TYPES) {
        for await (const entity of entitiesOf(lib, type)) {
            const list = valueAt(entity, PLACE_FIELD);
            if (!Array.isArray(list)) continue;
            const named = type === TYPE.device ? valueAt(entity, DEVICE_FIELDS.name) : undefined;
            const label = `${TYPE_NAMES.get(type)} ${q(typeof named === 'string' && named !== '' ? named : entity.key)}`;
            for (const line of says(list, nameOf)) console.log(`${label}: ${line}`);
        }
    }
    for await (const marks of entitiesOf(lib, TYPE.bookmarkSettings)) {
        for (const value of marks.values) {
            if (typeof value.field !== 'string' || !value.field.startsWith(BOOKMARK_FIELD)) continue;
            const list = valueOf(value);
            if (Array.isArray(list)) for (const line of says(list, nameOf)) console.log(`bookmark ${q(marks.key)} ${value.field}: ${line}`);
        }
    }
    const chats = await chatLists(store);
    for (const { list, label } of chats.lists) for (const line of says(list, nameOf, ['connection/'])) console.log(`${label}: ${line}`);
    console.log(`read ${chats.chats} chats, ${chats.messages} messages`);
}

const handles = fs.readdirSync(dataRoot).filter(handle => fs.existsSync(path.join(dataRoot, handle, STORE_DIR)));
const holders = processesHolding(handles.map(handle => fs.realpathSync(path.join(dataRoot, handle, STORE_DIR))));
if (holders?.length) {
    console.error(`error: stores held by ${holders.join(', ')}; stop the server first`);
    process.exit(1);
}
// Opened without `userStore`, which resumes worldbuilding jobs (writes) and waits for them on close.
for (const handle of handles) {
    console.log(`user ${handle}`);
    const lib = await LibraryEngine.open(loadEngine().binding, path.join(dataRoot, handle, STORE_DIR));
    try {
        await diagnose({ lib, chats: await ChatEngine.open(lib.store, libraryPeople(lib), await lib.nextIds()) }, handle);
    } finally {
        await lib.close();
    }
}
