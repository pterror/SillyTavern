#!/usr/bin/env node
// One-off: deletes the stored settings of the default author's note and guidance (CFG), and of each character's own.
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const USAGE = `Usage: bun scripts/delete-unused-defaults.mjs --data-root <data folder>
For each user, deletes the author's note and guidance (CFG) set as defaults and for characters, which prompts no longer
read. Those set in a chat and the Character's Notes of cards are kept. The settings history keeps the deleted
values. Prints what it deleted, or "nothing to delete"; running it again does no harm.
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
const { processesHolding } = await import('../src/store-processes.js');

const FIELDS = [['ext:note', 'author\'s note'], ['ext:cfg', 'guidance']];

/**
 * @param {any} lib
 * @param {string} handle
 * @returns {Promise<string>} what was done
 */
async function deleteDefaults(lib, handle) {
    const user = await lib.entity(TYPE.user, handle);
    const stored = FIELDS.flatMap(([field, name]) => (user?.values ?? [])
        .filter((/** @type {any} */ value) => value.field === field)
        .map((/** @type {any} */ { json }) => ({ field, name, own: JSON.parse(json ?? 'null')?.chara })));
    if (!stored.length) return 'nothing to delete';
    /** @type {object[]} */
    const records = [];
    const writes = historyWrites(await lib.stamper(null, records));
    for (const { field } of stored) records.push(...basedOn(user, writes.delete(user.id, field)));
    await lib.store.commit(records);
    return stored.map(({ name, own }) => `deleted the default ${name} and ${Array.isArray(own) ? own.length : 0} set for characters`).join('; ');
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
        const done = await deleteDefaults(lib, handle);
        console.log(handles.length > 1 ? `${handle}: ${done}` : done);
    } finally {
        await lib.close();
    }
}
