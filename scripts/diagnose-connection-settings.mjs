#!/usr/bin/env node
// Read-only diagnostic: per user folder, every connection statement (connection/*) at the user level, in presets,
// at tabs, devices, books, characters, groups, bookmarks and chats; the presets the user level switches on, in read
// order; and the connection the user level resolves to, with the place giving each setting. Prints values except
// connection/secret, shown as (set) or "". Reads every user folder under data/ (ST_DATA_ROOT overrides, for tests).
// Stop the server first.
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
const { STORE_DIR, closeUserStores, setStoreEngine, userStore } = await import('../src/user-stores.js');
const { CHAT_STATEMENTS, TYPE, chatStatementsAt } = await import('../src/library-codes.js');
const { ANY_SETTING, readAlong, resolveField, singleOf } = await import('../src/settings-cascade.js');
const { presetsIn } = await import('../src/settings-model/presets.js');
const { catalogOf } = await import('../src/settings-model/settings-compat.js');
const { readUserModel } = await import('../src/settings-model/user-store.js');
const { BOOKMARK_FIELD, DEVICE_FIELDS, PLACE_FIELD } = await import('../src/settings-places.js');
const { processesHolding } = await import('../src/store-processes.js');
const { CONNECTION_MODE, CONNECTION_MODEL, CONNECTION_SECRET, CONNECTION_TYPE, CONNECTION_URL } = await import('../public/scripts/settings.js');
setStoreEngine(() => loadEngine().binding);

/** @typedef {import('../src/settings-cascade.js').Statement} Statement */

const PAGE = 500;
const SWITCH = 'on:preset:';
const PLACE_TYPES = [TYPE.tabView, TYPE.device, TYPE.book, TYPE.character, TYPE.group];
const TYPE_NAMES = new Map(Object.entries(TYPE).map(([name, code]) => [code, name]));
const CORE = [CONNECTION_TYPE, CONNECTION_MODE, CONNECTION_URL, CONNECTION_MODEL, CONNECTION_SECRET].map(setting => setting.name);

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
    if (typeof value === 'string') return value === '' ? '""' : value;
    return JSON.stringify(value);
}

/**
 * Lines for `list`'s connection statements and preset switches, in list order.
 * @param {Statement[]} list
 * @param {(key: string) => string} nameOf
 */
function says(list, nameOf) {
    const out = [];
    for (const statement of list) {
        const name = singleOf(statement);
        if (name?.startsWith('connection/') && statement.aspect === 'value') out.push(`${name} ${shown(name, statement.value)}`);
        else if (name === undefined && JSON.stringify(statement.set).includes('"connection/')) out.push(`${statement.aspect} over ${JSON.stringify(statement.set)}`);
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

/** Chat statement lists: each chat's root and its messages'. @param {any} store */
async function* chatLists(store) {
    const { lib, chats } = store;
    for (const type of [TYPE.character, TYPE.group]) {
        for await (const owner of entitiesOf(lib, type)) {
            const tree = owner.id;
            const label = `chat ${q(owner.key)}`;
            const root = JSON.parse((await lib.store.chatQuery('state', { tree })).find((/** @type {any} */ e) => e.field === CHAT_STATEMENTS)?.json ?? 'null');
            if (Array.isArray(root)) yield { list: root, label };
            /** @type {(bigint | null)[]} */
            const queue = [null];
            while (queue.length) {
                const parent = /** @type {bigint | null} */ (queue.shift());
                for (const message of await chats.children(tree, parent)) {
                    queue.push(message);
                    const field = chatStatementsAt(message);
                    if (!(await lib.store.chatQuery('activeChanges', { message })).some((/** @type {{ key: unknown }} */ c) => c.key === field)) continue;
                    const list = JSON.parse((await lib.store.chatQuery('state', { tree, at: message })).find((/** @type {any} */ e) => e.field === field)?.json ?? 'null');
                    if (Array.isArray(list)) yield { list, label: `${label} message ${q(chats.externalId((await chats.stored([message])).get(message)))}` };
                }
            }
        }
    }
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
    for (const name of CORE) {
        const r = resolveField([user], name, catalog);
        const from = r.from === 'default' ? 'default' : r.level === 'user' ? 'user' : `preset ${q(nameOf(/** @type {string} */ (r.place)))}`;
        console.log(`resolved at user: ${name} ${shown(name, r.value)} from ${from}`);
    }

    for (const preset of [...presets].sort((a, b) => Number(!read.includes(a.key)) - Number(!read.includes(b.key)))) {
        const lines = says(/** @type {Statement[]} */ (Array.isArray(preset.values.statements) ? preset.values.statements : []), nameOf);
        if (!lines.some(line => line.startsWith('connection/')) && !read.includes(preset.key)) continue;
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
    for await (const { list, label } of chatLists(store)) for (const line of says(list, nameOf)) console.log(`${label}: ${line}`);
}

const handles = fs.readdirSync(dataRoot).filter(handle => fs.existsSync(path.join(dataRoot, handle, STORE_DIR)));
const holders = processesHolding(handles.map(handle => fs.realpathSync(path.join(dataRoot, handle, STORE_DIR))));
if (holders?.length) {
    console.error(`error: stores held by ${holders.join(', ')}; stop the server first`);
    process.exit(1);
}
try {
    for (const handle of handles) {
        console.log(`user ${handle}`);
        await diagnose(await userStore({ root: path.join(dataRoot, handle) }, handle), handle);
    }
} finally {
    await closeUserStores();
}
