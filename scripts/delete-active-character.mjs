#!/usr/bin/env node
// One-off: deletes the stored settings `active_character` and `active_group`, which nothing reads.
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const USAGE = `Usage: bun scripts/delete-active-character.mjs --data-root <data folder>
For each user, deletes the stored settings active_character and active_group, of the user, the devices and the tabs. No
other setting changes. The settings history keeps the deleted values. Prints what it deleted, or "nothing to delete";
running it again does no harm.
Stop the server first.`;

const { values: args } = parseArgs({ options: { 'data-root': { type: 'string' }, help: { type: 'boolean' } } });
if (args.help || !args['data-root']) {
    console.log(USAGE);
    process.exit(args.help ? 0 : 1);
}
const dataRoot = path.resolve(args['data-root']);
const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
process.chdir(ROOT);

const { setConfigFilePath } = await import('../src/util.js');
setConfigFilePath(path.join(ROOT, 'default', 'config.yaml'));
const { loadEngine } = await import('../engine/load.js');
const { STORE_DIR } = await import('../src/user-stores.js');
const { LibraryEngine } = await import('../src/library-engine.js');
const { TYPE } = await import('../src/library-codes.js');
const { basedOn, historyWrites } = await import('../src/entity-values.js');
const { PLACE_FIELD } = await import('../src/settings-places.js');
const { changed, singleOf } = await import('../src/settings-cascade.js');
const { processesHolding } = await import('../src/store-processes.js');

const NAMES = ['active_character', 'active_group'];
const PAGE = 500;

/**
 * @param {any} lib
 * @param {number} type
 */
async function* ofType(lib, type) {
    for (let after = null; ;) {
        const { entities, more } = await lib.store.libraryOfType(type, after, PAGE);
        for (const entity of await lib.entities(entities.map((/** @type {{ id: bigint }} */ e) => e.id))) if (entity) yield entity;
        if (!more || !entities.length) return;
        after = entities.at(-1).key;
    }
}

/**
 * @param {any} lib
 * @returns {Promise<string>} what was done
 */
async function deleteStored(lib) {
    /** @type {object[]} */
    const records = [];
    const writes = historyWrites(await lib.stamper(null, records));
    /** @type {Map<string, number>} */
    const deleted = new Map();
    for (const type of [TYPE.user, TYPE.device, TYPE.tabView]) {
        for await (const entity of ofType(lib, type)) {
            const json = entity.values.find((/** @type {any} */ value) => value.field === PLACE_FIELD)?.json;
            /** @type {any[]} */
            const statements = json === undefined ? [] : JSON.parse(json);
            const found = statements.map(singleOf).filter(name => name !== undefined && NAMES.includes(name));
            if (!found.length) continue;
            for (const name of found) deleted.set(name, (deleted.get(name) ?? 0) + 1);
            const kept = changed(statements, { delete: NAMES });
            records.push(...basedOn(entity, kept.length
                ? writes.json(entity.id, PLACE_FIELD, JSON.stringify(kept), undefined)
                : writes.delete(entity.id, PLACE_FIELD)));
        }
    }
    if (!deleted.size) return 'nothing to delete';
    await lib.store.commit(records);
    return [...deleted].map(([name, count]) => `deleted ${name} (${count} stored)`).join('; ');
}

const handles = fs.existsSync(dataRoot) ? fs.readdirSync(dataRoot).filter(handle => fs.existsSync(path.join(dataRoot, handle, STORE_DIR))).sort() : [];
if (!handles.length) {
    console.error(`error: no ${STORE_DIR}/ under ${JSON.stringify(dataRoot)}`);
    process.exit(1);
}
const holders = processesHolding(handles.map(handle => fs.realpathSync(path.join(dataRoot, handle, STORE_DIR))));
if (holders?.length) {
    console.error(`error: stores held by pid ${holders.join(',')}; stop the server first`);
    process.exit(1);
}
for (const handle of handles) {
    // Opened without `userStore`, which resumes worldbuilding jobs and waits for them on close.
    const lib = await LibraryEngine.open(loadEngine().binding, path.join(dataRoot, handle, STORE_DIR));
    try {
        const done = await deleteStored(lib);
        console.log(handles.length > 1 ? `${handle}: ${done}` : done);
    } finally {
        await lib.close();
    }
}
