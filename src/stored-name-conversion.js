import fs from 'node:fs';
import path from 'node:path';

import { LibraryEngine } from './library-engine.js';
import { NAME_STYLE_FIELD, TYPE } from './library-codes.js';
import { basedOn, historyWrites } from './entity-values.js';
import { STORE_DIR, STORED_NAMES_ACTIVATIONS, STORED_NAMES_BACKGROUND_LOCKS, STORED_NAMES_IMAGES, STORED_NAMES_NAME_STYLES, STORED_NAMES_SETTINGS, STORED_NAMES_WORLDBUILDING } from './user-stores.js';
import { actorIds } from './actor-ids.js';
import { extraField } from './chat-codec.js';
import { NAME_SUGGESTION_FIELD, SHARED_NAME_STYLE_FIELD, USER_VIEWS_FIELD } from './world-info-engine.js';
import { MARK_FIELD, STORED_IMAGES_DIRECTORY, THEME_FIELD, USER_NAME_STYLES, USER_SHARED_FIELD } from './name-styles-store.js';
import { WORLD_VIEWS_FIELD } from './world-info/worldbuilding-views.js';
import { AUTHOR } from './chat-engine.js';
import { BACKGROUND_STATEMENT_KEY, UPSTREAM_BACKGROUND_KEY, backgroundOfCss } from './upstream-chat-metadata.js';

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
const OLD_NAME_STYLE_FIELD = '\u0001look';
const OLD_SHARED_NAME_STYLE_FIELD = '\u0001sharedLook:';
const OLD_STORED_IMAGES_DIRECTORY = 'look-images';
const STATES = Object.freeze({ messagePointed: 'messageHover', wordPointed: 'wordHover' });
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
    for (const [field, before, json] of changed) records.push(...basedOn(entity, writes.json(entity.id, field, json, before)));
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

/**
 * A stored name style or trigger mark with its states under their names; `renamed` says whether one was under an old
 * name. A value of another shape is kept as it is.
 * @param {unknown} style
 */
function withStates(style) {
    if (!isRecord(style)) return { style, renamed: false };
    const { renamed, count } = renameKeys(/** @type {Record<string, unknown>} */ (style), STATES);
    return { style: renamed, renamed: count > 0 };
}

/**
 * A shared name style, `{ name, nameStyle }`, from one stored as `{ name, look }` or already converted.
 * @param {unknown} shared
 */
function sharedWithNameStyle(shared) {
    if (!isRecord(shared)) return { shared, renamed: false };
    const { renamed: named, count } = renameKeys(/** @type {Record<string, unknown>} */ (shared), { look: 'nameStyle' });
    const states = withStates(named.nameStyle);
    return { shared: { ...named, ...(Object.hasOwn(named, 'nameStyle') ? { nameStyle: states.style } : {}) }, renamed: count > 0 || states.renamed };
}

/**
 * The records that move an entity's name style from `OLD_NAME_STYLE_FIELD` to `NAME_STYLE_FIELD`, and its shared
 * styles and the user's theme and mark to their converted shapes.
 * @param {import('./entity-values.js').StoredEntity} entity
 * @param {ReturnType<typeof historyWrites> | null} writes for an entity whose values keep their history
 * @param {Counts} counts
 */
function nameStyleRecords(entity, writes, counts) {
    /** @type {object[]} */
    const records = [];
    const valueOf = (/** @type {string} */ field) => entity.values.find(v => v.field === field);
    const put = (/** @type {string} */ field, /** @type {unknown} */ value, /** @type {string | undefined} */ before) => {
        const json = JSON.stringify(value);
        records.push(...(writes ? writes.json(entity.id, field, json, before) : [{ kind: 'jsonValue', entity: entity.id, field, json }]));
    };
    const remove = (/** @type {string} */ field) => records.push(...(writes ? writes.delete(entity.id, field) : [{ kind: 'valueDelete', entity: entity.id, field }]));
    const old = valueOf(OLD_NAME_STYLE_FIELD);
    const current = valueOf(NAME_STYLE_FIELD);
    if (old) {
        remove(OLD_NAME_STYLE_FIELD);
        if (!current && old.json !== undefined) put(NAME_STYLE_FIELD, withStates(parsed(old.json)).style, undefined);
        counts.nameStyles++;
    }
    if (current?.json !== undefined) {
        const next = withStates(parsed(current.json));
        if (next.renamed) put(NAME_STYLE_FIELD, next.style, current.json);
    }
    for (const value of entity.values) {
        if (typeof value.field !== 'string' || value.json === undefined) continue;
        if (value.field.startsWith(OLD_SHARED_NAME_STYLE_FIELD)) {
            remove(value.field);
            const field = SHARED_NAME_STYLE_FIELD + value.field.slice(OLD_SHARED_NAME_STYLE_FIELD.length);
            if (!valueOf(field)) put(field, sharedWithNameStyle(parsed(value.json)).shared, undefined);
            counts.sharedNameStyles++;
        } else if (value.field.startsWith(SHARED_NAME_STYLE_FIELD) || (entity.type === TYPE.nameStyle && value.field.startsWith(USER_SHARED_FIELD))) {
            const next = sharedWithNameStyle(parsed(value.json));
            if (!next.renamed) continue;
            put(value.field, next.shared, value.json);
            if (value.field.startsWith(USER_SHARED_FIELD)) counts.sharedNameStyles++;
        } else if (entity.type === TYPE.nameStyle && entity.key === USER_NAME_STYLES && (value.field === THEME_FIELD || value.field === MARK_FIELD)) {
            const next = withStates(parsed(value.json));
            if (next.renamed) put(value.field, next.style, value.json);
        }
    }
    return basedOn(entity, records);
}

/**
 * Every name style under `NAME_STYLE_FIELD` (an entry's under `extensions.nameStyle`), every shared one under
 * `SHARED_NAME_STYLE_FIELD` as `{ name, nameStyle }`, and each style's, the theme's and the trigger mark's hover
 * states as `messageHover` and `wordHover`.
 * @param {LibraryEngine} lib
 * @param {StoredUser} user
 * @returns {Promise<Counts>}
 */
async function convertNameStyles(lib, { handle }) {
    const counts = { nameStyles: 0, sharedNameStyles: 0 };
    const actor = { user: handle };
    const fields = [OLD_NAME_STYLE_FIELD, NAME_STYLE_FIELD];
    await eachEntity(lib, [TYPE.character, TYPE.tag, TYPE.group], fields, async entity => {
        const records = nameStyleRecords(entity, null, counts);
        if (records.length > 0) await lib.store.commit(records);
    });
    await eachEntity(lib, [TYPE.persona], fields, async entity => {
        /** @type {object[]} */
        const keyed = [];
        const records = nameStyleRecords(entity, historyWrites(await lib.stamper(actor, keyed)), counts);
        if (records.length > 0) await lib.store.commit([...keyed, ...records]);
    });
    for (const type of [TYPE.book, TYPE.ownedBook, TYPE.nameStyle]) {
        /** @type {string | null} */
        let after = null;
        for (;;) {
            const { entities, more } = await lib.store.libraryOfType(type, after, PAGE);
            for (const entity of await lib.entities(entities.map((/** @type {{ id: bigint }} */ e) => e.id))) {
                if (!entity) continue;
                const records = nameStyleRecords(entity, null, counts);
                if (records.length === 0) continue;
                if (type === TYPE.nameStyle) await lib.store.commit(records);
                else await lib.books.inWorld(entity.id, (/** @type {unknown} */ form, /** @type {(records: object[]) => Promise<unknown>} */ commit) => commit(records));
            }
            if (!more || entities.length === 0) break;
            after = entities[entities.length - 1].key;
        }
    }
    await eachEntity(lib, [TYPE.entry], fields, async entry => {
        const old = entry.values.find(v => v.field === OLD_NAME_STYLE_FIELD);
        const current = entry.values.find(v => v.field === NAME_STYLE_FIELD);
        if (!old && !withStates(parsed(current?.json)).renamed) return;
        const book = BigInt(entry.key.slice(0, entry.key.indexOf(':')));
        const done = await lib.books.editEntryById(book, entry.id, (/** @type {Record<string, unknown>} */ written) => {
            if (!isRecord(written.extensions)) return written;
            const { renamed: extensions } = renameKeys(/** @type {Record<string, unknown>} */ (written.extensions), { look: 'nameStyle' });
            return { ...written, extensions: { ...extensions, nameStyle: withStates(extensions.nameStyle).style } };
        }, actor);
        if (done === 'ok' && old) counts.nameStyles++;
    });
    return counts;
}

/**
 * Moves the user's image store from `OLD_STORED_IMAGES_DIRECTORY` to `STORED_IMAGES_DIRECTORY`. An image is named by its
 * bytes' hash, so one in both is the same image.
 * @param {LibraryEngine} lib
 * @param {StoredUser} user
 * @returns {Promise<Counts>}
 */
async function moveStoredImages(lib, { root }) {
    const counts = { storedImages: 0 };
    const from = path.join(root, OLD_STORED_IMAGES_DIRECTORY);
    if (!fs.existsSync(from)) return counts;
    const to = path.join(root, STORED_IMAGES_DIRECTORY);
    counts.storedImages = fs.readdirSync(from).length;
    if (!fs.existsSync(to)) {
        fs.renameSync(from, to);
        return counts;
    }
    for (const name of fs.readdirSync(from)) {
        if (!fs.existsSync(path.join(to, name))) fs.renameSync(path.join(from, name), path.join(to, name));
    }
    fs.rmSync(from, { recursive: true });
    return counts;
}

/**
 * Every chat's locked background, kept under upstream's `custom_background` as a CSS `url(...)`, as the chat's
 * statement of `background.name` at the same message (or the whole chat), where the settings cascade reads it.
 * @param {LibraryEngine} lib
 * @param {StoredUser} user
 * @returns {Promise<Counts>}
 */
async function convertBackgroundLocks(lib, { handle }) {
    const counts = { backgroundLocks: 0 };
    const next = await lib.nextIds();
    /** @type {bigint | null} */
    let user = null;
    /**
     * @param {object[]} records
     * @param {{ tree: bigint } | { message: bigint }} where
     * @param {string | null} json the stored `custom_background`, or null where it was taken back
     */
    const restate = async (records, where, json) => {
        if (user === null) user = (await actorIds(lib.store, next, { user: handle }, records)).user;
        const background = json === null ? null : backgroundOfCss(parsed(json));
        const time = Date.now();
        records.push({ kind: 'stateChange', id: next.change++, ...where, time, author: AUTHOR.migration, key: BACKGROUND_STATEMENT_KEY, user, ...(background === null ? {} : { value: JSON.stringify(background) }) });
        counts.backgroundLocks++;
        return time;
    };
    for (let first = 0n; first < next.message; first += BigInt(PAGE)) {
        /** @type {object[]} */
        const records = [];
        for (let message = first; message < first + BigInt(PAGE) && message < next.message; message++) {
            for (const change of await lib.store.chatQuery('activeChanges', { message })) {
                if (change.key !== UPSTREAM_BACKGROUND_KEY) continue;
                const time = await restate(records, { message }, change.value);
                records.push({ kind: 'stateRevert', id: next.change++, reverts: change.id, time, author: AUTHOR.migration, user });
            }
        }
        if (records.length > 0) await lib.store.commit(records);
    }
    await eachEntity(lib, [TYPE.character, TYPE.group], [], async ({ id: tree }) => {
        const stated = (await lib.store.chatQuery('state', { tree })).find((/** @type {{ field: string }} */ e) => e.field === UPSTREAM_BACKGROUND_KEY);
        if (!stated) return;
        /** @type {object[]} */
        const records = [];
        const time = await restate(records, { tree }, stated.json);
        records.push({ kind: 'stateChange', id: next.change++, tree, time, author: AUTHOR.migration, key: UPSTREAM_BACKGROUND_KEY, user });
        await lib.store.commit(records);
    });
    return counts;
}

/** @type {readonly Step[]} */
export const STORED_NAME_STEPS = Object.freeze([
    { marker: STORED_NAMES_SETTINGS, changes: [STORE_DIR], convert: convertSettingNames },
    { marker: STORED_NAMES_WORLDBUILDING, changes: [STORE_DIR], convert: convertWorldNames },
    { marker: STORED_NAMES_ACTIVATIONS, changes: [STORE_DIR], convert: convertActivationReasons },
    { marker: STORED_NAMES_NAME_STYLES, changes: [STORE_DIR], convert: convertNameStyles },
    { marker: STORED_NAMES_IMAGES, changes: [OLD_STORED_IMAGES_DIRECTORY], convert: moveStoredImages },
    { marker: STORED_NAMES_BACKGROUND_LOCKS, changes: [STORE_DIR], convert: convertBackgroundLocks },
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
