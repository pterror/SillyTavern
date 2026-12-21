#!/usr/bin/env node
// One-off: rewrites each tab's greeting choice from the per-session store kept before a choice of a greeting not
// stored as an opening became a fork selection at the tree's root (session, then user, then anyone). Run with the
// server stopped.
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const USAGE = `Usage: bun scripts/convert-greeting-choices.mjs --data-root <data folder> [--user <handle>] [--dry-run]
In each user folder with a store/ (or only --user), each tab's choice of a card greeting at a chat's first message is
chosen again, oldest first, so it becomes the tab's, the user's and anyone's selection there and the former entry goes.
Once per store: a later run changes nothing. --dry-run counts them.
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
const { SPACE } = await import('../src/actor-ids.js');
setStoreEngine(() => loadEngine().binding);

const PAGE = 500;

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
        const former = /** @type {{ session: bigint, tree: bigint, card: bigint | null, index: number }[]} */ (await lib.store.chatQuery('formerGreetingChoices', {}));
        const [user] = await lib.store.chatQuery('ids', { space: SPACE.user, keys: [handle] });
        if (!former.length || user === null || user === undefined) {
            say('nothing to convert');
            continue;
        }
        const records = former.map(({ session, tree, card, index }) => (card === null
            ? { kind: 'greetingChoice', session, user, tree, index }
            : { kind: 'memberGreetingChoice', session, user, tree, card, index }));
        if (!dry) for (let i = 0; i < records.length; i += PAGE) await lib.store.commit(records.slice(i, i + PAGE));
        say(`${dry ? 'would convert' : 'converted'} ${records.length} greeting choice(s)`);
    }
} finally {
    await closeUserStores();
}
