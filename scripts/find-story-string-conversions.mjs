import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const USAGE = `Usage: node scripts/find-story-string-conversions.mjs --data-root <data folder>
Opens each user's store read-only and lists the changes, made with no user or session, that converted a stored story
string into a prompt list: where it was, the change, the change a revert would go back to, and what converting the
recovered story string again leaves out. Writes nothing. Run it with the server stopped.`;

const args = process.argv.slice(2);
const at = args.indexOf('--data-root');
const dataRoot = at === -1 ? undefined : args[at + 1];
if (!dataRoot || args.length !== 2) {
    console.error(USAGE);
    process.exit(2);
}

const { setConfigFilePath } = await import('../src/util.js');
setConfigFilePath(path.join(ROOT, 'default', 'config.yaml'));
const { loadEngine } = await import('../engine/load.js');
const { STORE_DIR } = await import('../src/user-stores.js');
const { findStoryStringConversions } = await import('../src/settings-model/story-string-audit.js');

const engine = loadEngine().binding;
const users = fs.readdirSync(dataRoot, { withFileTypes: true })
    .filter(d => d.isDirectory() && fs.existsSync(path.join(dataRoot, d.name, STORE_DIR)))
    .map(d => d.name)
    .sort();

for (const handle of users) {
    const store = await engine.Store.openReadOnly(path.join(dataRoot, handle, STORE_DIR));
    try {
        const found = await findStoryStringConversions(store);
        console.log(`${handle}: ${found.length} conversion${found.length === 1 ? '' : 's'} found`);
        for (const item of found) {
            console.log(`  ${item.where}, field ${JSON.stringify(item.field)}: change ${item.change} at ${new Date(item.time).toISOString()}`);
            console.log(`    revert to: ${item.revertTo === null ? 'none (history holds no earlier value)' : `change ${item.revertTo}`}`);
            if (item.warnings === null) console.log('    converted again: the earlier value isn\'t a story string that can be read');
            else if (item.warnings.length === 0) console.log('    converted again: whole');
            else for (const warning of item.warnings) console.log(`    converted again: ${warning}`);
        }
    } finally {
        await store.close();
    }
}
