import fs from 'node:fs';
import path from 'node:path';

import { LibraryEngine } from './library-engine.js';
import { TYPE } from './library-codes.js';
import { historyWrites } from './entity-values.js';
import { STORE_DIR, STORED_NAMES_SETTINGS } from './user-stores.js';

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

const isRecord = (/** @type {unknown} */ value) => typeof value === 'object' && value !== null && !Array.isArray(value);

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
        const value = JSON.parse(keybindings);
        if (isRecord(value)) {
            const { renamed, count } = renameKeys(value, COMMAND_IDS);
            counts.keybindings = count;
            if (count > 0) changed.push([KEYBINDINGS_FIELD, keybindings, JSON.stringify(renamed)]);
        }
    }
    const samplerSelect = stored(SAMPLER_SELECT_FIELD);
    if (samplerSelect !== undefined) {
        const value = JSON.parse(samplerSelect);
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

/** @type {readonly Step[]} */
export const STORED_NAME_STEPS = Object.freeze([
    { marker: STORED_NAMES_SETTINGS, changes: [STORE_DIR], convert: convertSettingNames },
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
