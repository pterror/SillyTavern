import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const USAGE = 'Usage: node scripts/convert-stored-names.mjs --data-root <data folder>\nRun it with the server stopped: it refuses while another process has a store open. It renames what each user\'s data stores under names this version renamed, after copying what it changes into the user\'s before-stored-names folder; running it again changes nothing.';

const args = process.argv.slice(2);
const at = args.indexOf('--data-root');
const dataRoot = at === -1 ? undefined : args[at + 1];
if (!dataRoot || args.length !== 2) {
    console.error(USAGE);
    process.exit(2);
}

const { setConfigFilePath } = await import('../src/util.js');
setConfigFilePath(path.join(ROOT, 'default', 'config.yaml'));
const { STORE_DIR } = await import('../src/user-stores.js');
const { processesHolding } = await import('../src/store-processes.js');

const stores = fs.readdirSync(dataRoot, { withFileTypes: true })
    .filter(d => d.isDirectory() && fs.existsSync(path.join(dataRoot, d.name, STORE_DIR)))
    .map(d => fs.realpathSync(path.join(dataRoot, d.name, STORE_DIR)));

const holding = processesHolding(stores);
if (holding === null) {
    console.error('This system can\'t be checked for a running server, so nothing was converted.');
    process.exit(1);
}
if (holding.length > 0) {
    console.error(`A store is open in process ${holding.join(', ')}: stop the server and run this again. Nothing was converted.`);
    process.exit(1);
}

const { loadEngine } = await import('../engine/load.js');
const { convertStoredNames } = await import('../src/stored-name-conversion.js');

const { users, skipped, backedUp, counts } = await convertStoredNames({ engine: loadEngine().binding, dataRoot });
const count = (/** @type {string} */ name) => counts[name] ?? 0;
console.log(`Users: ${users} (${skipped} already converted, ${backedUp} backed up before converting). Keybindings renamed: ${count('keybindings')}. Sampler selections renamed: ${count('samplerSelections')}. Name suggestions renamed: ${count('nameSuggestions')}. Saved views whose row fields were renamed: ${count('savedViews')}. Activation records whose reasons were renamed: ${count('activationRecords')}. Name styles moved to their new field: ${count('nameStyles')}. Shared name styles renamed: ${count('sharedNameStyles')}. Stored images moved to their new folder: ${count('storedImages')}. Chat background locks made chat statements: ${count('backgroundLocks')}.`);
