#!/usr/bin/env node
// One-off: makes every card tag a character doesn't carry a public use of it, and gives each character its card's tag
// order as its assignment order (LibraryTags.adoptCardTags), now that export writes a character's public uses, in that
// order, as its card's tags. Run with the server stopped.
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const USAGE = `Usage: bun scripts/convert-card-tags.mjs --data-root <data folder> [--user <handle>] [--dry-run]
In each user folder with a store/ (or only --user), each tag a character's card states and the character doesn't
carry is assigned to it, creating the tag if there is none, as a public use. Once per store: a later run changes
nothing, so tags removed afterwards stay removed. --dry-run counts them.
Stop the server first.`;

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
const { processesHolding } = await import('../src/store-processes.js');
setStoreEngine(() => loadEngine().binding);

const handles = (args.user ? [args.user] : fs.existsSync(dataRoot) ? fs.readdirSync(dataRoot) : []).filter(handle => fs.existsSync(path.join(dataRoot, handle, STORE_DIR))).sort();
if (!handles.length) {
    console.error(`error: no ${STORE_DIR}/ under ${JSON.stringify(dataRoot)}`);
    process.exit(1);
}
const holders = processesHolding(handles.map(handle => fs.realpathSync(path.join(dataRoot, handle, STORE_DIR))));
if (holders?.length) {
    console.error(`error: stores held by pid ${holders.join(',')}`);
    process.exit(1);
}
try {
    for (const handle of handles) {
        const say = (/** @type {string} */ line) => console.log(handles.length > 1 ? `${handle}: ${line}` : line);
        const { lib } = await userStore({ root: path.join(dataRoot, handle) }, handle);
        const result = await lib.tags.adoptCardTags({ dry });
        if (result.done) say('already converted');
        else say(`${dry ? 'would add' : 'added'} ${result.uses} card tag use(s) to ${result.characters} character(s); ${dry ? 'would order' : 'ordered'} the tags of ${result.ordered} character(s) as their cards`);
    }
} finally {
    await closeUserStores();
}
