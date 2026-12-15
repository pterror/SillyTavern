#!/usr/bin/env node
// Prints, for each user's store, where its theme is stated: which settings, at which levels, in which formats, and
// whether a value is there. It prints no values, names or keys. It reads a copy of each store, made in the system's
// temporary folder and deleted after, so the store itself is only read.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const USAGE = `Usage: bun scripts/diagnose-theme-settings.mjs --data-root <data folder> [--user <handle>]
Prints where each user's theme is stated (setting names, levels, formats, whether a value is there), no values.
Stop the server first.`;

const { values: args } = parseArgs({ options: { 'data-root': { type: 'string' }, user: { type: 'string' }, help: { type: 'boolean' } } });
if (args.help || !args['data-root']) {
    console.log(USAGE);
    process.exit(args.help ? 0 : 1);
}
const dataRoot = path.resolve(args['data-root']);
const here = path.dirname(fileURLToPath(import.meta.url));
process.chdir(path.join(here, '..'));

const { setConfigFilePath } = await import('../src/util.js');
setConfigFilePath(path.join(here, '..', 'default', 'config.yaml'));
const { loadEngine } = await import('../engine/load.js');
const { STORE_DIR, closeUserStores, setStoreEngine, userStore } = await import('../src/user-stores.js');
const { TYPE } = await import('../src/library-codes.js');
const { processesHolding } = await import('../src/store-processes.js');
const { THEME_FIELDS } = await import('../public/scripts/theme-fields.js');
const { SPACE } = await import('../src/actor-ids.js');
setStoreEngine(() => loadEngine().binding);

const PAGE = 500;
const TYPE_NAMES = new Map(Object.entries(TYPE).map(([name, code]) => [code, name]));
/** The entity types presets, templates and themes were stored as before presets (54a149325). */
const OLD_BUNDLE_TYPES = [TYPE.samplerPreset, TYPE.template, TYPE.theme];
const PLACE_TYPES = [TYPE.tabView, TYPE.device, TYPE.book, TYPE.character, TYPE.group];
const SWITCH = 'on:preset:';

/** A theme setting's name, from any name it was stored by; undefined for another setting. @param {string} name */
function themeName(name) {
    const field = name.startsWith('theme/') ? name.slice('theme/'.length) : name.startsWith('power_user.') ? name.slice('power_user.'.length) : undefined;
    return field !== undefined && THEME_FIELDS.includes(field) ? `theme/${field}` : undefined;
}

/** @param {any} v a stored value */
const valueOf = v => (v.text !== undefined ? v.text : v.json === undefined ? undefined : JSON.parse(v.json));
/** @param {any} entity @param {string} field */
const valueAt = (entity, field) => {
    const v = entity?.values.find((/** @type {any} */ value) => value.field === field);
    return v === undefined ? undefined : valueOf(v);
};
/** @param {unknown} value */
const isMap = value => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
/** @param {unknown} value */
const isAppDefault = value => isMap(value) && /** @type {any} */ (value).$default === true;
/** @param {any} statement */
const nameOf = statement => (isMap(statement?.set) && statement.set.key === 'name' ? statement.set.equals : undefined);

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

/** @param {any} lib @param {bigint} entity */
async function historyFieldsOf(lib, entity) {
    const out = [];
    /** @type {any} */
    let after;
    for (;;) {
        const page = await lib.store.worldQuery('historyFields', { entity, ...(after === undefined ? {} : { after }), limit: PAGE });
        out.push(...page.fields);
        if (!page.more || !page.fields.length) return out;
        after = page.fields[page.fields.length - 1];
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

/** @param {any} lib @param {bigint} entity @param {string} field @param {bigint} id */
async function valueAfter(lib, entity, field, id) {
    const found = await lib.store.worldQuery('historyValue', { entity, field, id });
    return found === null ? undefined : found.json ? JSON.parse(found.value) : found.value;
}

/**
 * What a statement list says of the theme: the theme settings it states (and whether each is the app default), and its
 * switches, by what the preset switched on is.
 * @param {any[]} list
 * @param {(key: string) => string} presetKind
 */
function listSays(list, presetKind) {
    const out = [];
    for (const statement of list) {
        const name = nameOf(statement);
        if (typeof name === 'string' && themeName(name) && statement.aspect === 'value') out.push(`${name}${isAppDefault(statement.value) ? ' (app default)' : ''}`);
        if (typeof statement?.aspect === 'string' && statement.aspect.startsWith(SWITCH)) {
            out.push(`switch ${statement.value === true ? 'on' : 'off'}${statement.set === true ? '' : ' (of some settings)'}: ${presetKind(statement.aspect.slice(SWITCH.length))}`);
        }
    }
    return out;
}

/**
 * What a former `{ bundles, overrides }` map says of the theme.
 * @param {any} map
 * @param {(key: string) => string} presetKind
 */
function mapSays(map, presetKind) {
    const out = [];
    const overrides = isMap(map?.overrides) ? map.overrides : {};
    for (const [name, value] of Object.entries(overrides)) {
        if (themeName(name)) out.push(`${name}${isAppDefault(value) ? ' (app default)' : ''}`);
        if (name === 'on/' && isMap(value)) {
            for (const [id, on] of Object.entries(value)) if (id.startsWith('preset:')) out.push(`on/ ${on === true ? 'on' : 'off'}: ${presetKind(id.slice('preset:'.length))}`);
        }
    }
    if (isMap(map?.bundles)) for (const group of Object.keys(map.bundles)) out.push(`bundle ${group}`);
    return out;
}

/** @param {string} label @param {string[]} lines */
function print(label, lines) {
    if (!lines.length) return;
    const counts = new Map();
    for (const line of lines) counts.set(line, (counts.get(line) ?? 0) + 1);
    console.log(`  ${label}:`);
    for (const [line, n] of counts) console.log(`    ${line}${n > 1 ? ` (x${n})` : ''}`);
}

/** @param {string} root the user's folder */
function filesSay(root) {
    for (const [label, file] of [['settings.json', path.join(root, 'settings.json')], ['settings.before-model/settings.json', path.join(root, 'settings.before-model', 'settings.json')]]) {
        if (!fs.existsSync(file)) continue;
        try {
            const power = JSON.parse(fs.readFileSync(file, 'utf8'))?.power_user ?? {};
            const fields = THEME_FIELDS.filter(field => power[field] !== undefined);
            console.log(`  ${label}: theme chosen: ${typeof power.theme === 'string' && power.theme !== '' ? 'yes' : 'no'}; theme fields with a value: ${fields.length}/${THEME_FIELDS.length}`);
        } catch {
            console.log(`  ${label}: not JSON`);
        }
    }
    for (const folder of [path.join(root, 'themes'), path.join(root, 'settings.before-model', 'themes')]) {
        if (fs.existsSync(folder)) console.log(`  ${path.relative(root, folder)}/: ${fs.readdirSync(folder).filter(f => f.endsWith('.json')).length} theme file(s)`);
    }
}

/** @param {any} store @param {string} handle */
async function diagnose(store, handle) {
    const { lib } = store;
    const [converter] = await lib.store.chatQuery('ids', { space: SPACE.session, keys: ['convert-settings-statements'] });
    console.log(`  converted by the converter: ${converter === null || converter === undefined ? 'no' : 'yes'}`);

    const counts = [];
    for (const type of [TYPE.preset, ...OLD_BUNDLE_TYPES, ...PLACE_TYPES, TYPE.bookmarkSettings]) {
        let n = 0;
        for await (const entity of entitiesOf(lib, type)) if (entity) n++;
        counts.push(`${TYPE_NAMES.get(type)} ${n}`);
    }
    console.log(`  entities: ${counts.join(', ')}`);

    /** @type {Map<string, string>} */
    const kinds = new Map();
    let themes = 0, oldThemes = 0;
    for await (const preset of entitiesOf(lib, TYPE.preset)) {
        const list = valueAt(preset, 'statements');
        const own = Array.isArray(list) ? list.map(nameOf).filter(name => typeof name === 'string' && themeName(name)).length : 0;
        const old = preset.values.filter((/** @type {any} */ v) => typeof v.field === 'string' && v.field.startsWith('o:') && themeName(v.field.slice(2))).length;
        if (own) themes++;
        if (old) oldThemes++;
        kinds.set(preset.key, own || old ? `a theme preset (${own ? `${own} statements` : ''}${own && old ? ', ' : ''}${old ? `${old} former o: fields` : ''})` : 'a preset of no theme');
    }
    console.log(`  presets holding a theme: ${themes} as statements, ${oldThemes} in the former o: fields`);
    const presetKind = (/** @type {string} */ key) => kinds.get(key) ?? 'a preset not there';

    for await (const theme of entitiesOf(lib, TYPE.theme)) {
        const fields = theme.values.map((/** @type {any} */ v) => v.field).filter((/** @type {unknown} */ f) => typeof f === 'string');
        console.log(`  a former theme entity: ${fields.filter((/** @type {string} */ f) => THEME_FIELDS.includes(f)).length} theme fields`);
    }

    const user = await lib.entity(TYPE.user, handle);
    if (!user) console.log('  no user entity');
    else {
        const fields = user.values.map((/** @type {any} */ v) => v.field).filter((/** @type {unknown} */ f) => typeof f === 'string');
        const lines = [];
        for (const field of fields) {
            if (field.startsWith('b:')) lines.push(`${field} (a former selection) present`);
            else if (field.startsWith('o:') && themeName(field.slice(2))) lines.push(`${field} present${isAppDefault(valueAt(user, field)) ? ' (app default)' : ''}`);
            else if (field === 'o:on/') lines.push(...mapSays({ overrides: { 'on/': valueAt(user, field) } }, presetKind));
        }
        const list = valueAt(user, 'stmt:settings');
        if (Array.isArray(list)) lines.push(...listSays(list, presetKind).map(line => `stmt:settings ${line}`));
        print('user level now', lines);

        const history = [];
        for (const field of await historyFieldsOf(lib, user.id)) {
            if (typeof field !== 'string' || !(field.startsWith('b:') || field === 'o:on/' || field === 'stmt:settings' || (field.startsWith('o:') && themeName(field.slice(2))))) continue;
            const changes = await changesOf(lib, user.id, field);
            const last = changes[0];
            const by = changes.some((/** @type {any} */ c) => converter !== null && converter !== undefined && c.session === converter) ? ', changed by the converter' : '';
            history.push(`${field}: ${changes.length} change(s), the last a ${last?.kind ?? 'none'}${by}; ${fields.includes(field) ? 'present' : 'absent'} now`);
            if (field !== 'stmt:settings') continue;
            // Each version of the list, newest first: who wrote it and what it said of the theme.
            for (const [n, change] of changes.entries()) {
                const value = change.kind !== 'delete' ? await valueAfter(lib, user.id, field, change.id) : undefined;
                const says = Array.isArray(value) ? listSays(value, presetKind) : [];
                const who = converter !== null && converter !== undefined && change.session === converter ? 'the converter' : change.session === null ? 'the app (no session)' : 'a session';
                history.push(`  stmt:settings version -${n}: a ${change.kind} by ${who}; ${Array.isArray(value) ? `${value.length} statements` : 'no list'}; theme: ${says.length ? says.join('; ') : 'nothing'}`);
            }
        }
        print('user level history', history);
    }

    for (const type of PLACE_TYPES) {
        const lines = [];
        for await (const entity of entitiesOf(lib, type)) {
            const stored = valueAt(entity, 'stmt:settings');
            if (Array.isArray(stored)) lines.push(...listSays(stored, presetKind));
            else if (isMap(stored)) lines.push(...mapSays(stored, presetKind).map(line => `former map: ${line}`));
        }
        print(`${TYPE_NAMES.get(type)} levels`, lines);
    }
}

const handles = (args.user ? [args.user] : fs.readdirSync(dataRoot)).filter(handle => fs.existsSync(path.join(dataRoot, handle, STORE_DIR)));
const holders = processesHolding(handles.map(handle => fs.realpathSync(path.join(dataRoot, handle, STORE_DIR))));
if (holders?.length) {
    console.error(`The stores are open in another process (${holders.join(', ')}); stop the server first.`);
    process.exit(1);
}
const copies = fs.mkdtempSync(path.join(os.tmpdir(), 'diagnose-theme-'));
try {
    for (const [i, handle] of handles.entries()) {
        console.log(`user ${i + 1}`);
        filesSay(path.join(dataRoot, handle));
        const copy = path.join(copies, String(i));
        fs.cpSync(path.join(dataRoot, handle, STORE_DIR), path.join(copy, STORE_DIR), { recursive: true });
        await diagnose(await userStore({ root: copy }, handle), handle);
    }
} finally {
    await closeUserStores();
    fs.rmSync(copies, { recursive: true, force: true });
}
