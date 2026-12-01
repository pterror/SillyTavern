import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const USAGE = `Usage: node scripts/convert-story-strings.mjs --data-root <data folder> [--write]
Converts the Handlebars story strings each user's store still holds (in context templates, and stated at the user's,
characters' and groups' levels) into context templates' prompt lists, and prints what each conversion leaves out.
Without --write it opens each store read-only and only reports what it would write. Run it with the server stopped.`;

const args = process.argv.slice(2);
const at = args.indexOf('--data-root');
const dataRoot = at === -1 ? undefined : args[at + 1];
const write = args.includes('--write');
if (!dataRoot || args.length !== (write ? 3 : 2)) {
    console.error(USAGE);
    process.exit(2);
}

const { setConfigFilePath } = await import('../src/util.js');
setConfigFilePath(path.join(ROOT, 'default', 'config.yaml'));
const { loadEngine } = await import('../engine/load.js');
const { LibraryEngine } = await import('../src/library-engine.js');
const { STORE_DIR } = await import('../src/user-stores.js');
const { convertStoredStoryStrings } = await import('../src/settings-model/story-string-store.js');

const engine = loadEngine().binding;
const users = fs.readdirSync(dataRoot, { withFileTypes: true })
    .filter(d => d.isDirectory() && fs.existsSync(path.join(dataRoot, d.name, STORE_DIR)))
    .map(d => d.name)
    .sort();

for (const handle of users) {
    const dir = path.join(dataRoot, handle, STORE_DIR);
    const lib = write ? await LibraryEngine.open(engine, dir) : await readOnly(dir);
    try {
        const found = await convertStoredStoryStrings(lib, handle, { write });
        console.log(`${handle}: ${found.length} story string${found.length === 1 ? '' : 's'} ${write ? 'converted' : 'to convert'}`);
        for (const { where, warnings } of found) {
            console.log(`  ${where}: ${warnings.length ? 'leaves out' : 'converts whole'}`);
            for (const warning of warnings) console.log(`    ${warning}`);
        }
    } finally {
        await lib.close();
    }
}
if (!write) console.log('Dry run: nothing was written. Run again with --write to convert.');

/**
 * @param {string} dir
 */
async function readOnly(dir) {
    const store = await engine.Store.openReadOnly(dir);
    return new LibraryEngine(store, await store.libraryNextId());
}
