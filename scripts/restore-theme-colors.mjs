#!/usr/bin/env node
// For each converted store under data/ (ST_DATA_ROOT overrides, for tests): each theme setting upstream had
// (`originalTheme`) whose value at the user level differs from upstream's is stated at the user level; devices and
// tabs stop stating it with another value; a switched-on theme preset all of whose values then lose is switched off at
// the user level. Reads no chats. Idempotent. Stop the server first.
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
const { TYPE } = await import('../src/library-codes.js');
const { basedOn, historyWrites } = await import('../src/entity-values.js');
const { ANY_SETTING, PRESET_LEVEL, VALUE, readAlong, resolveField, singleOf, singles } = await import('../src/settings-cascade.js');
const { holdsSection, switchStatement } = await import('../src/settings-model/presets.js');
const { catalogOf, isAppDefault } = await import('../src/settings-model/settings-compat.js');
const { DEVICE_FIELDS, PLACE_FIELD } = await import('../src/settings-places.js');
const { processesHolding } = await import('../src/store-processes.js');
const { schemaOf } = await import('../public/scripts/setting-schemas.js');
const { SPACE } = await import('../src/actor-ids.js');
const { originalTheme, sameThemeValue } = await import('./former-choices.mjs');

/** @typedef {import('../src/settings-cascade.js').Statement} Statement */

const PAGE = 500;
const SWITCH = 'on:preset:';
/** Writes as the converter's session, as restore-theme-choices.mjs does. */
const CONVERTER_SESSION = 'convert-settings-statements';
const q = JSON.stringify;

/** @param {any} v a stored value */
const valueOf = v => (v.text !== undefined ? v.text : v.json === undefined ? undefined : JSON.parse(v.json));
/** @param {any} entity @param {string} field */
const valueAt = (entity, field) => {
    const v = entity?.values.find((/** @type {any} */ value) => value.field === field);
    return v === undefined ? undefined : valueOf(v);
};

/** @param {string} name @param {unknown} value */
const valueNamed = (name, value) => (isAppDefault(value) ? /** @type {any} */ (schemaOf(name))?.default : value);

/** @param {unknown} value */
const shown = value => (typeof value === 'string' && !/[\n\r]/.test(value) ? value : q(value));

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
 * @param {any} lib
 * @param {string} handle
 * @param {any} entity
 * @param {unknown} list
 */
async function writeList(lib, handle, entity, list) {
    /** @type {object[]} */
    const records = [];
    const stamped = historyWrites(await lib.stamper({ user: handle, session: CONVERTER_SESSION }, records));
    const was = entity.values.find((/** @type {any} */ v) => v.field === PLACE_FIELD)?.json;
    records.push(...basedOn(entity, stamped.json(entity.id, PLACE_FIELD, JSON.stringify(list), was)));
    await lib.store.commit(records);
}

/**
 * @param {any} lib
 * @param {string} handle
 * @param {string} root user folder
 * @param {(line: string) => void} say
 */
async function restore(lib, handle, root, say) {
    const original = originalTheme(root);
    const names = Object.keys(original);
    const user = await lib.entity(TYPE.user, handle);
    if (!names.length || !user) return;
    const [session] = await lib.store.chatQuery('ids', { space: SPACE.session, keys: [CONVERTER_SESSION] });
    if (session === null || session === undefined) {
        console.error(`skipped store ${q(handle)} unconverted`);
        return;
    }

    /** @type {Map<string, Statement[]>} */
    const presets = new Map();
    /** @type {Map<string, string>} */
    const presetNames = new Map();
    for await (const preset of entitiesOf(lib, TYPE.preset)) {
        const statements = valueAt(preset, 'statements');
        presets.set(preset.key, Array.isArray(statements) ? statements : []);
        const name = valueAt(preset, 'name');
        presetNames.set(preset.key, typeof name === 'string' && name !== '' ? name : preset.key);
    }
    const catalog = catalogOf((/** @type {string} */ key) => presets.get(key));

    const stored = valueAt(user, PLACE_FIELD);
    /** @type {Statement[]} */
    let list = Array.isArray(stored) ? stored : [];
    const at = () => [{ level: 'user', statements: list }];
    for (const name of names) {
        const want = original[name];
        if (sameThemeValue(valueNamed(name, resolveField(at(), name, catalog).value), want)) continue;
        // First in the list, ahead of any statement over several settings that covers it.
        list = [...singles({ [name]: want }), ...list.filter(statement => singleOf(statement) !== name)];
        say(`set user ${name} ${shown(want)}`);
    }

    const { presets: read } = readAlong(at(), ANY_SETTING, catalog).order;
    for (const key of read) {
        const statements = presets.get(key) ?? [];
        const stated = statements.map(singleOf);
        if (!stated.length || stated.some(name => name === undefined) || !holdsSection('theme', Object.fromEntries(stated.map(name => [name, true])))) continue;
        const loses = (/** @type {string} */ name) => {
            const r = resolveField(at(), name, catalog);
            return !(r.level === PRESET_LEVEL && r.place === key);
        };
        if (!stated.every(name => loses(/** @type {string} */ (name)))) continue;
        const aspect = `${SWITCH}${key}`;
        const own = list.findIndex(statement => statement.set === true && statement.aspect === aspect);
        list = own === -1 ? [...list, switchStatement(key, false)] : list.map((statement, i) => (i === own ? { ...statement, value: false } : statement));
        say(`switched-off user ${q(presetNames.get(key) ?? key)}`);
    }
    if (list !== stored && JSON.stringify(list) !== JSON.stringify(stored ?? [])) await writeList(lib, handle, user, list);

    for (const type of [TYPE.device, TYPE.tabView]) {
        for await (const entity of entitiesOf(lib, type)) {
            const statements = valueAt(entity, PLACE_FIELD);
            if (!Array.isArray(statements)) continue;
            // A deleted device is never read again.
            if (type === TYPE.device && valueAt(entity, DEVICE_FIELDS.deleted) !== undefined) continue;
            const named = type === TYPE.device ? valueAt(entity, DEVICE_FIELDS.name) : undefined;
            const label = `${type === TYPE.device ? 'device' : 'tab'} ${q(typeof named === 'string' && named !== '' ? named : entity.key)}`;
            const taken = statements.filter(statement => {
                const name = singleOf(statement);
                return name !== undefined && statement.aspect === VALUE && Object.hasOwn(original, name) && !sameThemeValue(valueNamed(name, statement.value), original[name]);
            });
            if (!taken.length) continue;
            for (const statement of taken) say(`removed ${label} ${singleOf(statement)}`);
            await writeList(lib, handle, entity, statements.filter(statement => !taken.includes(statement)));
        }
    }
}

const handles = fs.existsSync(dataRoot) ? fs.readdirSync(dataRoot).filter(handle => fs.existsSync(path.join(dataRoot, handle, STORE_DIR))) : [];
if (!handles.length) {
    console.error(`error: no ${STORE_DIR}/ under ${q(dataRoot)}`);
    process.exit(1);
}
const holders = processesHolding(handles.map(handle => fs.realpathSync(path.join(dataRoot, handle, STORE_DIR))));
if (holders?.length) {
    console.error(`error: stores held by pid ${holders.join(',')}`);
    process.exit(1);
}
for (const handle of handles) {
    // Prefixed with the handle when there are several stores, like grep with several files.
    const say = (/** @type {string} */ line) => console.log(handles.length > 1 ? `${handle}: ${line}` : line);
    // Opened without `userStore`, which resumes worldbuilding jobs and waits for them on close.
    const lib = await LibraryEngine.open(loadEngine().binding, path.join(dataRoot, handle, STORE_DIR));
    try {
        await restore(lib, handle, path.join(dataRoot, handle), say);
    } finally {
        await lib.close();
    }
}
