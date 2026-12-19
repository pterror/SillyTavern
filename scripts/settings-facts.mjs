#!/usr/bin/env node
// Read-only: prints facts about each user's stored theme and connection settings, for finding why a converted store
// lost them: which levels state them, which presets are switched on there, what the store kept from before presets and
// in what order the converter's session and other sessions wrote the user's list. One fact a line, naming the user
// folders, settings by name, levels and kinds, and counting the rest: never a value, a secret or a preset's name. No
// arguments: it reads every user folder under the repo's data/ (ST_DATA_ROOT names another, for tests). Stop the
// server first.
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
const { TYPE } = await import('../src/library-codes.js');
const { singleOf, singlesOf } = await import('../src/settings-cascade.js');
const { holdsSection } = await import('../src/settings-model/presets.js');
const { processesHolding } = await import('../src/store-processes.js');
const { SPACE } = await import('../src/actor-ids.js');
const { schemaOf, settingNames } = await import('../public/scripts/setting-schemas.js');
const { CONNECTION_TYPES } = await import('../public/scripts/connection-settings.js');
const { BUNDLE_FOLDERS } = await import('../src/bundle-files.js');
const { FILES_ASIDE } = await import('../src/settings-store.js');
setStoreEngine(() => loadEngine().binding);

/** @typedef {import('../src/settings-cascade.js').Statement} Statement */

const PAGE = 500;
const LIST = 'stmt:settings';
const SWITCH = 'on:preset:';
const DEFINED = 'model:defined';
/** The user's choice of a connection profile, before presets (54a149325^ refs.js). */
const PROFILE_CHOICE = 's:profile';
const CONVERTER_SESSION = 'convert-settings-statements';
const PLACE_TYPES = [TYPE.tabView, TYPE.device, TYPE.book, TYPE.character, TYPE.group];
const TYPE_NAMES = new Map(Object.entries(TYPE).map(([name, code]) => [code, name]));
const COLORS = new Set(settingNames().filter(name => name.startsWith('theme/') && /** @type {any} */ (schemaOf(name))?.css !== undefined));

/** @param {any} v */
const valueOf = v => (v.text !== undefined ? v.text : JSON.parse(v.json));
/** @param {any} entity @param {string} field */
const valueAt = (entity, field) => {
    const v = entity?.values.find((/** @type {any} */ value) => value.field === field);
    return v === undefined ? undefined : valueOf(v);
};
/** @param {unknown} color */
function channels(color) {
    const found = typeof color === 'string' ? /^rgba?\(([^)]*)\)$/.exec(color.trim()) : null;
    if (!found) return undefined;
    const parts = found[1].split(',').map(part => Number(part.trim()));
    return parts.length < 3 || parts.some(n => !Number.isFinite(n)) ? undefined : [...parts.slice(0, 3), parts[3] ?? 1].join(',');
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

/** @param {any} lib @param {bigint} entity @param {string} field */
async function changesOf(lib, entity, field) {
    const out = [];
    /** @type {bigint | undefined} */
    let before;
    for (;;) {
        const page = await lib.store.worldQuery('history', { entity, field, ...(before === undefined ? {} : { before }), limit: PAGE });
        out.push(...page.changes);
        if (!page.more || !page.changes.length) return out;
        before = page.changes[page.changes.length - 1].id;
    }
}

/**
 * What a list states of the theme and the connection, as names and counts.
 * @param {unknown} list
 * @param {Map<string, { statements: Statement[] }>} presets
 */
function factsOf(list, presets) {
    const statements = Array.isArray(list) ? /** @type {Statement[]} */ (list) : [];
    const names = statements.map(singleOf).filter(name => name !== undefined);
    const colors = statements.filter(s => COLORS.has(String(singleOf(s))));
    const atDefault = colors.filter(s => channels(s.value) !== undefined && channels(s.value) === channels(/** @type {any} */ (schemaOf(String(singleOf(s))))?.default));
    const switches = statements.filter(s => s.set === true && s.value === true && typeof s.aspect === 'string' && s.aspect.startsWith(SWITCH)).map(s => s.aspect.slice(SWITCH.length));
    const holding = (/** @type {string} */ section) => switches.filter(key => presets.has(key) && holdsSection(section, singlesOf({ statements: presets.get(key)?.statements ?? [] }))).length;
    const type = statements.find(s => singleOf(s) === 'connection/type');
    return {
        statements: statements.length,
        colors: colors.length,
        colorsAtDefault: atDefault.length,
        connection: [...new Set(names.filter(name => name.startsWith('connection/')))].sort(),
        typeKnown: type === undefined ? null : Object.hasOwn(CONNECTION_TYPES, /** @type {any} */ (type.value)),
        themeSwitched: holding('theme'),
        connectionSwitched: switches.filter(key => presets.has(key) && (presets.get(key)?.statements ?? []).some(s => String(singleOf(s)).startsWith('connection/'))).length,
        danglingSwitches: switches.filter(key => !presets.has(key)).length,
    };
}

/** @param {string} label @param {ReturnType<typeof factsOf>} f */
function show(label, f) {
    console.log(`  ${label}: ${f.statements} statements`);
    if (f.colors) console.log(`  ${label}: ${f.colors} theme colors, ${f.colorsAtDefault} of them at their default`);
    if (f.themeSwitched) console.log(`  ${label}: ${f.themeSwitched} theme presets switched on`);
    for (const name of f.connection) console.log(`  ${label}: states ${name}`);
    if (f.typeKnown === false) console.log(`  ${label}: its connection/type names no type the app knows`);
    if (f.connectionSwitched) console.log(`  ${label}: ${f.connectionSwitched} connection presets switched on`);
    if (f.danglingSwitches) console.log(`  ${label}: ${f.danglingSwitches} switches of presets that don't exist`);
}

/** The kinds of entity the store kept before presets (54a149325), by what they were. */
const FORMER = Object.freeze([
    [TYPE.theme, 'themes'], [TYPE.samplerPreset, 'sampler presets'], [TYPE.template, 'templates'], [TYPE.connectionProfile, 'connection profiles'],
]);

/** @param {any} store @param {string} handle */
async function report(store, handle) {
    const { lib } = store;
    const [converter] = await lib.store.chatQuery('ids', { space: SPACE.session, keys: [CONVERTER_SESSION] });
    /** @type {Map<string, { statements: Statement[] }>} */
    const presets = new Map();
    for await (const preset of entitiesOf(lib, TYPE.preset)) presets.set(preset.key, { statements: valueAt(preset, 'statements') ?? [] });
    const themePresets = [...presets.values()].filter(p => holdsSection('theme', singlesOf({ statements: p.statements })));
    const connectionPresets = [...presets.values()].filter(p => p.statements.some(s => String(singleOf(s)).startsWith('connection/')));
    console.log(`  presets: ${presets.size}`);
    console.log(`  theme presets: ${themePresets.length}`);
    console.log(`  presets stating a connection: ${connectionPresets.length}`);
    const unknownType = connectionPresets.filter(p => {
        const type = p.statements.find(s => singleOf(s) === 'connection/type');
        return type && !Object.hasOwn(CONNECTION_TYPES, /** @type {any} */ (type.value));
    }).length;
    if (unknownType) console.log(`  presets whose connection/type names no type the app knows: ${unknownType}`);
    for (const [type, what] of FORMER) {
        let count = 0;
        for await (const entity of entitiesOf(lib, type)) if (entity.values.some((/** @type {any} */ v) => v.field === DEFINED)) count++;
        if (count) console.log(`  ${what} kept as records from before presets: ${count}`);
    }
    const aside = path.join(dataRoot, handle, FILES_ASIDE);
    for (const [section, folder] of Object.entries(BUNDLE_FOLDERS)) {
        const dir = path.join(aside, folder);
        const files = fs.existsSync(dir) ? fs.readdirSync(dir).filter(name => name.endsWith('.json')).length : 0;
        if (files) console.log(`  ${section} files set aside: ${files}`);
    }

    const user = await lib.entity(TYPE.user, handle);
    if (!user) {
        console.log('  no user entity');
        return;
    }
    const fieldsFrom = (/** @type {string} */ prefix) => user.values.filter((/** @type {any} */ v) => typeof v.field === 'string' && v.field.startsWith(prefix)).length;
    if (fieldsFrom('o:')) console.log(`  user: ${fieldsFrom('o:')} settings in the format before statement lists`);
    if (fieldsFrom('b:')) console.log(`  user: ${fieldsFrom('b:')} choices made before presets, not yet switches`);
    if (valueAt(user, PROFILE_CHOICE) !== undefined || (await changesOf(lib, user.id, PROFILE_CHOICE)).length) console.log('  user: chose a connection profile before presets');
    show('user', factsOf(valueAt(user, LIST), presets));
    const writes = (await changesOf(lib, user.id, LIST)).reverse();
    /** @type {[string, number][]} */
    const runs = [];
    for (const change of writes) {
        const by = converter !== undefined && converter !== null && change.session === converter ? 'by the converter\'s session' : change.kind === 'delete' ? 'deleting it' : 'by another session';
        if (runs.at(-1)?.[0] === by) runs[runs.length - 1][1]++;
        else runs.push([by, 1]);
    }
    console.log(`  user: writes of its settings, oldest first:${runs.length ? '' : ' none'}`);
    for (const [by, n] of runs) console.log(`    ${n} ${by}`);
    for (const type of PLACE_TYPES) {
        let count = 0;
        /** @type {Record<string, number>} */
        const tally = {};
        for await (const entity of entitiesOf(lib, type)) {
            const list = valueAt(entity, LIST);
            if (!Array.isArray(list)) continue;
            count++;
            const f = factsOf(list, presets);
            if (f.colors) tally['stating theme colors'] = (tally['stating theme colors'] ?? 0) + 1;
            if (f.colorsAtDefault) tally['stating theme colors at their default'] = (tally['stating theme colors at their default'] ?? 0) + 1;
            if (f.themeSwitched) tally['switching a theme preset on'] = (tally['switching a theme preset on'] ?? 0) + 1;
            if (f.connection.length) tally['stating connection settings'] = (tally['stating connection settings'] ?? 0) + 1;
            if (f.connectionSwitched) tally['switching a connection preset on'] = (tally['switching a connection preset on'] ?? 0) + 1;
            if (f.typeKnown === false) tally['stating an unknown connection/type'] = (tally['stating an unknown connection/type'] ?? 0) + 1;
            if (f.danglingSwitches) tally['switching presets that don\'t exist'] = (tally['switching presets that don\'t exist'] ?? 0) + 1;
            const converted = (await changesOf(lib, entity.id, LIST)).filter(change => change.session === converter).length;
            if (converted > 1) tally['written by the converter\'s session more than once'] = (tally['written by the converter\'s session more than once'] ?? 0) + 1;
        }
        if (!count) continue;
        console.log(`  ${TYPE_NAMES.get(type)}: ${count} with settings`);
        for (const [what, n] of Object.entries(tally)) console.log(`  ${TYPE_NAMES.get(type)}: ${n} ${what}`);
    }
}

const handles = fs.existsSync(dataRoot) ? fs.readdirSync(dataRoot).filter(handle => fs.existsSync(path.join(dataRoot, handle, STORE_DIR))).sort() : [];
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
        console.log(`user folder ${handle}`);
        await report(await userStore({ root: path.join(dataRoot, handle) }, handle), handle);
    }
} finally {
    await closeUserStores();
}
