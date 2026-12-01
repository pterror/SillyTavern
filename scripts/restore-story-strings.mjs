import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const USAGE = `Usage: node scripts/restore-story-strings.mjs --store <a user's store folder, as data/<user>/store> --revert "<context template name>=<change id>" [--revert ...] [--write]
Takes each named context template's story string back from history, as that change of its story_string left it, and
converts it into the template's prompt list in place of the list it holds; prints what each conversion leaves out.
Refuses, writing nothing, unless every change is a change of that template's story string. Without --write it opens
the store read-only and only reports. Run it with the server stopped.`;

const args = process.argv.slice(2);
/** @type {string | undefined} */
let dir;
/** @type {{ name: string, change: bigint }[]} */
const targets = [];
let write = false;
let understood = true;
for (let i = 0; i < args.length; i++) {
    const revert = args[i] === '--revert' ? /^(.+)=(\d+)$/.exec(args[i + 1] ?? '') : null;
    if (args[i] === '--store' && args[i + 1]) dir = args[++i];
    else if (args[i] === '--write') write = true;
    else if (revert) {
        targets.push({ name: revert[1], change: BigInt(revert[2]) });
        i++;
    } else understood = false;
}
if (!understood || !dir || targets.length === 0) {
    console.error(USAGE);
    process.exit(2);
}

const { setConfigFilePath } = await import('../src/util.js');
setConfigFilePath(path.join(ROOT, 'default', 'config.yaml'));
const { loadEngine } = await import('../engine/load.js');
const { LibraryEngine } = await import('../src/library-engine.js');
const { restoreStoryStrings } = await import('../src/settings-model/story-string-restore.js');

const engine = loadEngine().binding;
const lib = write ? await LibraryEngine.open(engine, dir) : await (async () => {
    const store = await engine.Store.openReadOnly(dir);
    return new LibraryEngine(store, await store.libraryNextId());
})();
try {
    const restored = await restoreStoryStrings(lib, targets, { write });
    for (const { name, change, warnings } of restored) {
        console.log(`${name}: story string of change ${change} ${write ? 'converted into its list' : 'to convert into its list'}; ${warnings.length ? 'leaves out:' : 'converts whole'}`);
        for (const warning of warnings) console.log(`  ${warning}`);
    }
    if (!write) console.log('Dry run: nothing was written. Run again with --write to apply.');
} catch (error) {
    console.error(`Refused, nothing written: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
} finally {
    await lib.close();
}
