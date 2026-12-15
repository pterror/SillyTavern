#!/usr/bin/env node
// For a store convert-settings-statements.mjs converted before 36220d44f: switches on again the theme each level chose
// before presets (54a149325), and takes back the theme colors the page stated since at the user's level only because
// it showed the default theme. Run it with the server stopped; --dry-run prints what it would change.
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const USAGE = `Usage: bun scripts/restore-theme-choices.mjs --data-root <data folder> [--user <handle>] [--dry-run]
For each user folder holding a store/ (or only --user's) that the settings converter converted: the theme a level chose
before presets is switched on again at it, unless it switches a theme on already (a theme kept only as the entity of
that time becomes a preset), and the user's level no longer states the default color of a theme color that the page
stated since the conversion. Running it again changes nothing. Stop the server first.`;

const { values: args } = parseArgs({ options: { 'data-root': { type: 'string' }, user: { type: 'string' }, 'dry-run': { type: 'boolean' }, help: { type: 'boolean' } } });
if (args.help || !args['data-root']) {
    console.log(USAGE);
    process.exit(args.help ? 0 : 1);
}
const dataRoot = path.resolve(args['data-root']);
const dry = args['dry-run'] === true;
const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
process.chdir(ROOT);

const { setConfigFilePath } = await import('../src/util.js');
setConfigFilePath(path.join(ROOT, 'default', 'config.yaml'));
const { loadEngine } = await import('../engine/load.js');
const { STORE_DIR, closeUserStores, setStoreEngine, userStore } = await import('../src/user-stores.js');
const { TYPE } = await import('../src/library-codes.js');
const { basedOn, historyWrites } = await import('../src/entity-values.js');
const { singleOf, singles, singlesOf } = await import('../src/settings-cascade.js');
const { SECTION_LABELS, holdsSection, presetDraft, switchStatement } = await import('../src/settings-model/presets.js');
const { keyOf } = await import('../src/settings-model/keys.js');
const { writeDrafts } = await import('../src/settings-model/model-store.js');
const { processesHolding } = await import('../src/store-processes.js');
const { SPACE } = await import('../src/actor-ids.js');
const { schemaOf, settingNames } = await import('../public/scripts/setting-schemas.js');
const { THEME_FIELDS } = await import('../public/scripts/theme-fields.js');
setStoreEngine(() => loadEngine().binding);

/** @typedef {import('../src/settings-cascade.js').Statement} Statement */

const PAGE = 500;
const SECTION = 'theme';
const CHOICE = `b:${SECTION}`;
const LIST = 'stmt:settings';
const BOOKMARK_LIST = 'stmt:settings:';
const SWITCH = 'on:preset:';
/** The converter's session: this script writes as it, so the converter takes what it changes as converted. */
const CONVERTER_SESSION = 'convert-settings-statements';
const PLACE_TYPES = [TYPE.tabView, TYPE.device, TYPE.book, TYPE.character, TYPE.group];
/** The theme's colors, which the page's color pickers state when they show one (their CSS variable's settings). */
const COLORS = settingNames().filter(name => name.startsWith(`${SECTION}/`) && /** @type {any} */ (schemaOf(name))?.css !== undefined);

/** @param {any} v a stored value */
const valueOf = v => (v.text !== undefined ? v.text : JSON.parse(v.json));
/** @param {any} entity @param {string} field */
const valueAt = (entity, field) => {
    const v = entity?.values.find((/** @type {any} */ value) => value.field === field);
    return v === undefined ? undefined : valueOf(v);
};
/** @param {unknown} value */
const isMap = value => Boolean(value) && typeof value === 'object' && !Array.isArray(value);

/**
 * A CSS color's channels, alpha 1 when not given; undefined for another value.
 * @param {unknown} color
 */
function channels(color) {
    const found = typeof color === 'string' ? /^rgba?\(([^)]*)\)$/.exec(color.trim()) : null;
    if (!found) return undefined;
    const parts = found[1].split(',').map(part => Number(part.trim()));
    if (parts.length < 3 || parts.some(n => !Number.isFinite(n))) return undefined;
    return [...parts.slice(0, 3), parts[3] ?? 1].join(',');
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

/** @param {any} lib @param {bigint} entity */
async function fieldsOf(lib, entity) {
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

/** @param {any} lib @param {bigint} entity @param {string} field @param {bigint} id */
async function valueAfter(lib, entity, field, id) {
    const found = await lib.store.worldQuery('historyValue', { entity, field, id });
    return found === null ? undefined : found.json ? JSON.parse(found.value) : found.value;
}

/**
 * The theme a place's map chose before presets, in the newest map its field held before the converter wrote it.
 * @param {any} lib
 * @param {any} entity
 * @param {string} field
 * @param {bigint} session the converter's
 * @returns {Promise<unknown>} the chosen entity's id
 */
async function placeChoice(lib, entity, field, session) {
    const changes = await changesOf(lib, entity.id, field);
    const converted = changes.findIndex(change => change.session === session);
    if (converted === -1) return undefined;
    for (const change of changes.slice(converted + 1)) {
        if (change.kind === 'delete') continue;
        const value = await valueAfter(lib, entity.id, field, change.id);
        if (isMap(value)) return isMap(value.bundles) ? value.bundles[SECTION] : undefined;
    }
    return undefined;
}

/**
 * @param {any} store
 * @param {string} handle
 */
async function restore(store, handle) {
    const { lib } = store;
    const [session] = await lib.store.chatQuery('ids', { space: SPACE.session, keys: [CONVERTER_SESSION] });
    if (session === null || session === undefined) {
        console.log('  not converted: the converter reads its choices (convert-settings-statements.mjs)');
        return;
    }
    const actor = { user: handle, session: CONVERTER_SESSION };

    /** @type {Map<string, Statement[]>} each preset's list, by key */
    const presets = new Map();
    /** @type {Map<string, string>} each preset's key, by name */
    const names = new Map();
    for await (const preset of entitiesOf(lib, TYPE.preset)) {
        presets.set(preset.key, valueAt(preset, 'statements') ?? []);
        names.set(String(valueAt(preset, 'name') ?? preset.key), preset.key);
    }
    /** @type {Map<string, any>} the themes stored before presets, by id */
    const themes = new Map();
    for await (const theme of entitiesOf(lib, TYPE.theme)) themes.set(String(theme.id), theme);
    /** @type {any[]} */
    const drafts = [];
    const holdsTheme = (/** @type {string} */ key) => holdsSection(SECTION, singlesOf({ statements: presets.get(key) ?? [] }));

    /** The theme preset of a theme entity's id: the theme preset of its name, else one made from it. */
    const presetOf = (/** @type {unknown} */ id) => {
        const theme = themes.get(String(id));
        if (!theme) {
            console.log('  a theme chosen before presets is no theme entity there: left out');
            return undefined;
        }
        for (const name of [theme.key, `${theme.key} (${SECTION_LABELS.theme})`]) {
            const key = names.get(name);
            if (key !== undefined && holdsTheme(key)) return key;
        }
        const values = Object.fromEntries(theme.values
            .filter((/** @type {any} */ v) => typeof v.field === 'string' && THEME_FIELDS.includes(v.field))
            .map((/** @type {any} */ v) => [`${SECTION}/${v.field}`, valueOf(v)]));
        let unique = theme.key;
        for (let n = 2; names.has(unique); n++) unique = `${theme.key} ${n}`;
        const key = keyOf(handle, `preset:theme:${theme.key}`);
        const statements = singles(values);
        drafts.push(presetDraft(key, unique, statements));
        presets.set(key, statements);
        names.set(unique, key);
        console.log(`  preset ${key}: "${unique}", made of the theme chosen before presets`);
        return key;
    };

    /** A list switching the chosen theme on at its end, unless it switches a theme on already. */
    const choosing = (/** @type {Statement[]} */ list, /** @type {unknown} */ id) => {
        if (id === undefined || list.some(statement => statement.value === true && statement.aspect.startsWith(SWITCH) && holdsTheme(statement.aspect.slice(SWITCH.length)))) return list;
        const key = presetOf(id);
        return key === undefined ? list : [...list, switchStatement(key)];
    };

    /** @type {[any, [string, unknown][], string][]} each entity's changes */
    const writes = [];

    const user = await lib.entity(TYPE.user, handle);
    if (user) {
        const now = /** @type {Statement[]} */ (valueAt(user, LIST) ?? []);
        let list = now;
        /** @type {[string, unknown][]} */
        const changes = [];
        // The choice: as it is, or its newest value in history where a save before the converter deleted it.
        let choice = valueAt(user, CHOICE);
        if (choice === undefined) {
            const changesOfChoice = await changesOf(lib, user.id, CHOICE);
            if (!changesOfChoice.some(change => change.session === session)) {
                const last = changesOfChoice.find(change => change.kind !== 'delete');
                if (last) choice = await valueAfter(lib, user.id, CHOICE, last.id);
            }
        } else changes.push([CHOICE, undefined]);
        list = choosing(list, choice);
        // The colors the page stated at the default since the converter wrote the list.
        const versions = await changesOf(lib, user.id, LIST);
        const converted = versions.find(change => change.session === session && change.kind !== 'delete');
        const had = converted ? /** @type {Statement[]} */ (await valueAfter(lib, user.id, LIST, converted.id) ?? []) : null;
        if (had) {
            const stated = new Set(had.map(singleOf).filter(name => name !== undefined));
            const taken = list.filter(statement => {
                const name = singleOf(statement);
                return name !== undefined && COLORS.includes(name) && !stated.has(name) && channels(statement.value) !== undefined
                    && channels(statement.value) === channels(/** @type {any} */ (schemaOf(name))?.default);
            });
            if (taken.length) {
                console.log(`  user: the default color the page stated since the conversion taken back: ${taken.map(singleOf).join(', ')}`);
                list = list.filter(statement => !taken.includes(statement));
            }
        }
        if (list !== now) changes.push([LIST, list]);
        writes.push([user, changes, 'user']);
    }

    for (const type of PLACE_TYPES) {
        for await (const entity of entitiesOf(lib, type)) {
            const list = valueAt(entity, LIST);
            if (!Array.isArray(list)) continue;
            const next = choosing(list, await placeChoice(lib, entity, LIST, session));
            if (next !== list) writes.push([entity, [[LIST, next]], `${Object.entries(TYPE).find(([, code]) => code === type)?.[0]} ${entity.key}`]);
        }
    }
    for await (const marks of entitiesOf(lib, TYPE.bookmarkSettings)) {
        /** @type {[string, unknown][]} */
        const changes = [];
        for (const field of await fieldsOf(lib, marks.id)) {
            if (typeof field !== 'string' || !field.startsWith(BOOKMARK_LIST)) continue;
            const list = valueAt(marks, field);
            if (!Array.isArray(list)) continue;
            const next = choosing(list, await placeChoice(lib, marks, field, session));
            if (next !== list) changes.push([field, next]);
        }
        writes.push([marks, changes, `bookmarks of tree ${marks.key}`]);
    }

    if (!dry && drafts.length) await writeDrafts(lib, drafts, { actor });
    for (const [entity, changes, label] of writes) {
        const kept = changes.filter(([field, value]) => value !== undefined || entity.values.some((/** @type {any} */ v) => v.field === field));
        if (!kept.length) continue;
        console.log(`  ${label}: ${kept.map(([field, value]) => (value === undefined ? `-${field}` : `${field} (${Array.isArray(value) ? `${value.length} statements` : 'set'})`)).join(', ')}`);
        if (dry) continue;
        /** @type {object[]} */
        const records = [];
        const stamped = historyWrites(await lib.stamper(actor, records));
        for (const [field, value] of kept) {
            const was = entity.values.find((/** @type {any} */ v) => v.field === field);
            if (value === undefined) records.push(...basedOn(entity, stamped.delete(entity.id, field)));
            else records.push(...basedOn(entity, stamped.json(entity.id, field, JSON.stringify(value), was?.json)));
        }
        await lib.store.commit(records);
    }
}

const handles = (args.user ? [args.user] : fs.readdirSync(dataRoot)).filter(handle => fs.existsSync(path.join(dataRoot, handle, STORE_DIR)));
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
        await restore(await userStore({ root: path.join(dataRoot, handle) }, handle), handle);
    }
} finally {
    await closeUserStores();
}
