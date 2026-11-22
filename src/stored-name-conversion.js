import fs from 'node:fs';
import path from 'node:path';

import { LibraryEngine } from './library-engine.js';
import { TYPE } from './library-codes.js';
import { historyWrites } from './entity-values.js';
import { STORE_DIR, STORED_NAMES_ACTIVATIONS, STORED_NAMES_SETTINGS, STORED_NAMES_WORLDBUILDING } from './user-stores.js';
import { actorIds } from './actor-ids.js';
import { extraField } from './chat-codec.js';
import { NAME_SUGGESTION_FIELD, USER_VIEWS_FIELD } from './world-info-engine.js';
import { WORLD_VIEWS_FIELD } from './world-info/worldbuilding-views.js';

// Under each user's folder: one folder per run that converted something, named by its start time, holding a copy of
// what that run changed as it was before.
export const STORED_NAMES_BACKUPS = 'before-stored-names';

const KEYBINDINGS_FIELD = 'o:power_user.keybindings';
const SAMPLER_SELECT_FIELD = 'o:power_user.sampler_select';
const COMMAND_IDS = Object.freeze({
    'alternatives.moveUp': 'swipes.moveUp',
    'alternatives.moveDown': 'swipes.moveDown',
    'alternatives.moveFirst': 'swipes.moveFirst',
    'alternatives.moveLast': 'swipes.moveLast',
    'message.alternatives': 'message.swipes',
});
const OLD_NAME_SUGGESTION_FIELD = '\u0001namesOffer';
const ROW_FIELDS = Object.freeze({ comesIn: 'status', goes: 'position' });
const PAGE = 500;

const isRecord = (/** @type {unknown} */ value) => typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * @param {string | undefined} text
 * @returns {unknown} undefined when it isn't JSON
 */
function parsed(text) {
    try {
        return text === undefined ? undefined : JSON.parse(text);
    } catch {
        return undefined;
    }
}

/**
 * @typedef {import('./library-engine.js').LibraryEngine} LibraryEngine
 * @typedef {Record<string, number>} Counts
 * @typedef {{ handle: string, root: string }} StoredUser
 * @typedef {{ marker: string, changes: string[], convert: (lib: LibraryEngine, user: StoredUser) => Promise<Counts> }} Step
 */

/**
 * `object` with each key `renames` names under its new name; a key already there under its new name keeps its value.
 * @param {Record<string, unknown>} object
 * @param {Record<string, string>} renames
 * @returns {{ renamed: Record<string, unknown>, count: number }}
 */
function renameKeys(object, renames) {
    /** @type {Record<string, unknown>} */
    const renamed = {};
    let count = 0;
    for (const [key, value] of Object.entries(object)) {
        const to = Object.hasOwn(renames, key) ? renames[key] : undefined;
        if (to === undefined) {
            renamed[key] = value;
            continue;
        }
        count++;
        if (!Object.hasOwn(object, to)) renamed[to] = value;
    }
    return { renamed, count };
}

/**
 * The user's keybindings by the swipes' command ids, and the samplers a backend's sampler selection lists as `visible`.
 * @param {LibraryEngine} lib
 * @param {StoredUser} user
 * @returns {Promise<Counts>}
 */
async function convertSettingNames(lib, { handle }) {
    const counts = { keybindings: 0, samplerSelections: 0 };
    const entity = await lib.entity(TYPE.user, handle);
    if (!entity) return counts;
    /** @type {[string, string, string][]} */
    const changed = [];
    const stored = (/** @type {string} */ field) => entity.values.find(v => v.field === field)?.json;
    const keybindings = stored(KEYBINDINGS_FIELD);
    if (keybindings !== undefined) {
        const value = parsed(keybindings);
        if (isRecord(value)) {
            const { renamed, count } = renameKeys(value, COMMAND_IDS);
            counts.keybindings = count;
            if (count > 0) changed.push([KEYBINDINGS_FIELD, keybindings, JSON.stringify(renamed)]);
        }
    }
    const samplerSelect = stored(SAMPLER_SELECT_FIELD);
    if (samplerSelect !== undefined) {
        const value = parsed(samplerSelect);
        if (isRecord(value)) {
            const next = Object.fromEntries(Object.entries(value).map(([backend, select]) => {
                if (!isRecord(select)) return [backend, select];
                const { renamed, count } = renameKeys(select, { shown: 'visible' });
                counts.samplerSelections += count;
                return [backend, renamed];
            }));
            if (counts.samplerSelections > 0) changed.push([SAMPLER_SELECT_FIELD, samplerSelect, JSON.stringify(next)]);
        }
    }
    if (changed.length === 0) return counts;
    /** @type {object[]} */
    const records = [];
    const writes = historyWrites(await lib.stamper({ user: handle }, records));
    for (const [field, before, json] of changed) records.push(...writes.json(entity.id, field, json, before));
    await lib.store.commit(records);
    return counts;
}

/**
 * Calls `visit` with each entity of `types`, holding only `fields`.
 * @param {LibraryEngine} lib
 * @param {number[]} types
 * @param {(string | number)[]} fields
 * @param {(entity: import('./entity-values.js').StoredEntity) => Promise<void>} visit
 */
async function eachEntity(lib, types, fields, visit) {
    for (const type of types) {
        /** @type {string | null} */
        let after = null;
        for (;;) {
            const { entities, more } = await lib.store.libraryOfType(type, after, PAGE);
            const stored = await lib.entities(entities.map((/** @type {{ id: bigint }} */ e) => e.id), { fields, lists: [] });
            for (const entity of stored) if (entity) await visit(entity);
            if (!more || entities.length === 0) break;
            after = entities[entities.length - 1].key;
        }
    }
}

/**
 * A saved view with its row fields under their names; `renamed` says whether one was under an old name.
 * @param {unknown} view
 */
function viewWithRowFields(view) {
    if (!isRecord(view) || !Array.isArray(/** @type {any} */ (view).fields)) return { view, renamed: false };
    const fields = /** @type {unknown[]} */ (/** @type {any} */ (view).fields);
    const next = fields.map(field => (typeof field === 'string' && Object.hasOwn(ROW_FIELDS, field) ? ROW_FIELDS[/** @type {keyof typeof ROW_FIELDS} */ (field)] : field));
    const renamed = next.some((field, at) => field !== fields[at]);
    return { view: renamed ? { ...view, fields: [...new Set(next)] } : view, renamed };
}

/**
 * A world's name suggestion under `NAME_SUGGESTION_FIELD`, and the row fields of its saved views, the author's and the
 * reader's, as `status` and `position`.
 * @param {LibraryEngine} lib
 * @returns {Promise<Counts>}
 */
async function convertWorldNames(lib) {
    const counts = { nameSuggestions: 0, savedViews: 0 };
    const fields = [OLD_NAME_SUGGESTION_FIELD, NAME_SUGGESTION_FIELD, WORLD_VIEWS_FIELD, USER_VIEWS_FIELD];
    await eachEntity(lib, [TYPE.book, TYPE.ownedBook], fields, async book => {
        const valueOf = (/** @type {string} */ field) => book.values.find(v => v.field === field);
        /** @type {object[]} */
        const records = [];
        const suggestion = valueOf(OLD_NAME_SUGGESTION_FIELD);
        if (suggestion) {
            records.push({ kind: 'valueDelete', entity: book.id, field: OLD_NAME_SUGGESTION_FIELD });
            if (!valueOf(NAME_SUGGESTION_FIELD) && suggestion.text !== undefined) records.push({ kind: 'textValue', entity: book.id, field: NAME_SUGGESTION_FIELD, text: suggestion.text });
            counts.nameSuggestions++;
        }
        const worldViews = valueOf(WORLD_VIEWS_FIELD);
        const worldList = parsed(worldViews?.json ?? worldViews?.text);
        if (Array.isArray(worldList)) {
            const next = worldList.map(viewWithRowFields);
            const renamed = next.filter(v => v.renamed).length;
            if (renamed > 0) {
                const views = JSON.stringify(next.map(v => v.view));
                records.push(worldViews?.json !== undefined
                    ? { kind: 'jsonValue', entity: book.id, field: WORLD_VIEWS_FIELD, json: views }
                    : { kind: 'textValue', entity: book.id, field: WORLD_VIEWS_FIELD, text: views });
                counts.savedViews += renamed;
            }
        }
        const userViews = valueOf(USER_VIEWS_FIELD);
        const userLayer = parsed(userViews?.text);
        if (isRecord(userLayer)) {
            let renamed = 0;
            const changed = isRecord(userLayer.changed) ? Object.fromEntries(Object.entries(userLayer.changed).map(([id, view]) => {
                const next = viewWithRowFields(view);
                if (next.renamed) renamed++;
                return [id, next.view];
            })) : userLayer.changed;
            const own = Array.isArray(userLayer.own) ? userLayer.own.map((/** @type {unknown} */ view) => {
                const next = viewWithRowFields(view);
                if (next.renamed) renamed++;
                return next.view;
            }) : userLayer.own;
            if (renamed > 0) {
                records.push({ kind: 'textValue', entity: book.id, field: USER_VIEWS_FIELD, text: JSON.stringify({ ...userLayer, changed, own }) });
                counts.savedViews += renamed;
            }
        }
        if (records.length > 0) await lib.books.inWorld(book.id, (/** @type {unknown} */ form, /** @type {(records: object[]) => Promise<unknown>} */ commit) => commit(records));
    });
    return counts;
}

/**
 * An activation record with each entry's and each cut's `why` as `reason`; null when none was under the old name.
 * @param {unknown} record
 */
function withReasons(record) {
    if (!isRecord(record)) return null;
    let renamed = false;
    const rename = (/** @type {unknown} */ item) => {
        if (!isRecord(item)) return item;
        const { renamed: next, count } = renameKeys(/** @type {Record<string, unknown>} */ (item), { why: 'reason' });
        if (count > 0) renamed = true;
        return next;
    };
    const { entries, cut } = /** @type {{ entries?: unknown, cut?: unknown }} */ (record);
    const next = {
        ...record,
        ...(Array.isArray(entries) ? { entries: entries.map(rename) } : {}),
        ...(Array.isArray(cut) ? { cut: cut.map(rename) } : {}),
    };
    return renamed ? next : null;
}

/**
 * Every stored message's activation record, `extra.activations`, with its reasons as `reason`.
 * @param {LibraryEngine} lib
 * @param {StoredUser} user
 * @returns {Promise<Counts>}
 */
async function convertActivationReasons(lib, { handle }) {
    const counts = { activationRecords: 0 };
    const field = extraField('activations');
    const next = await lib.nextIds();
    /** @type {bigint | null} */
    let user = null;
    for (let first = 0n; first < next.message; first += BigInt(PAGE)) {
        const ids = [];
        for (let id = first; id < first + BigInt(PAGE) && id < next.message; id++) ids.push(id);
        /** @type {object[]} */
        const records = [];
        for (const message of await lib.store.chatQuery('messages', { ids })) {
            const stored = message?.values.find((/** @type {{ field: unknown }} */ v) => v.field === field);
            const record = withReasons(parsed(stored?.json));
            if (record === null) continue;
            if (user === null) user = (await actorIds(lib.store, next, { user: handle }, records)).user;
            records.push({ kind: 'jsonValue', message: message.id, field, json: JSON.stringify(record), user });
            counts.activationRecords++;
        }
        if (records.length > 0) await lib.store.commit(records);
    }
    return counts;
}

/** @type {readonly Step[]} */
export const STORED_NAME_STEPS = Object.freeze([
    { marker: STORED_NAMES_SETTINGS, changes: [STORE_DIR], convert: convertSettingNames },
    { marker: STORED_NAMES_WORLDBUILDING, changes: [STORE_DIR], convert: convertWorldNames },
    { marker: STORED_NAMES_ACTIVATIONS, changes: [STORE_DIR], convert: convertActivationReasons },
]);

/**
 * Converts every user's store under `dataRoot` that a step's marker says isn't converted yet: first copies what the
 * due steps change into `<user>/STORED_NAMES_BACKUPS/<time>/`, then runs each due step and writes its marker. A step
 * that stopped part way is run again, and changes only what is still under an old name.
 * @param {{ engine: any, dataRoot: string, now?: Date }} options
 * @returns {Promise<{ users: number, skipped: number, backedUp: number, counts: Counts }>}
 */
export async function convertStoredNames({ engine, dataRoot, now = new Date() }) {
    const handles = fs.readdirSync(dataRoot, { withFileTypes: true })
        .filter(d => d.isDirectory() && fs.existsSync(path.join(dataRoot, d.name, STORE_DIR)))
        .map(d => d.name);
    const time = now.toISOString().replace(/[:.]/g, '-');
    /** @type {Counts} */
    const counts = {};
    let skipped = 0;
    let backedUp = 0;
    for (const handle of handles) {
        const root = path.join(dataRoot, handle);
        const dir = path.join(root, STORE_DIR);
        const due = STORED_NAME_STEPS.filter(step => !fs.existsSync(path.join(dir, step.marker)));
        if (due.length === 0) {
            skipped++;
            continue;
        }
        const backup = path.join(root, STORED_NAMES_BACKUPS, time);
        for (const changed of new Set(due.flatMap(step => step.changes))) {
            if (fs.existsSync(path.join(root, changed))) fs.cpSync(path.join(root, changed), path.join(backup, changed), { recursive: true, errorOnExist: true, force: false });
        }
        backedUp++;
        const lib = await LibraryEngine.open(engine, dir);
        try {
            for (const step of due) {
                for (const [name, count] of Object.entries(await step.convert(lib, { handle, root }))) counts[name] = (counts[name] ?? 0) + count;
                fs.writeFileSync(path.join(dir, step.marker), '');
            }
        } finally {
            await lib.close();
        }
    }
    return { users: handles.length, skipped, backedUp, counts };
}
