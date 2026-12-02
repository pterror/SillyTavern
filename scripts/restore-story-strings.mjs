import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const USAGE = `Usage: node scripts/restore-story-strings.mjs --data-root <data folder> [--write]
       node scripts/restore-story-strings.mjs --store <a user's store folder, as data/<user>/store> --revert "<context template name>=<change id>" [--revert ...] [--write]
With --data-root, takes back from history every story string that a conversion made with no user or session removed
(as scripts/find-story-string-conversions.mjs lists them), in each user's store, and converts it into the list in place
of the one the conversion left. What a user or session changed since its conversion is left as it is and listed;
running it again changes nothing.
With --store, takes each named context template's story string back from history, as that change of its story_string
left it, and converts it into the template's list in place of the list it holds. Refuses, writing nothing, unless
every change is a change of that template's story string.
Both print what each conversion leaves out. Without --write they open the stores read-only and only report. Run it
with the server stopped: it refuses while another process has a store open.`;

const args = process.argv.slice(2);
/** @type {string | undefined} */
let dir;
/** @type {string | undefined} */
let dataRoot;
/** @type {{ name: string, change: bigint }[]} */
const targets = [];
let write = false;
let understood = true;
for (let i = 0; i < args.length; i++) {
    const revert = args[i] === '--revert' ? /^(.+)=(\d+)$/.exec(args[i + 1] ?? '') : null;
    if (args[i] === '--store' && args[i + 1]) dir = args[++i];
    else if (args[i] === '--data-root' && args[i + 1]) dataRoot = args[++i];
    else if (args[i] === '--write') write = true;
    else if (revert) {
        targets.push({ name: revert[1], change: BigInt(revert[2]) });
        i++;
    } else understood = false;
}
if (!understood || (dataRoot === undefined) === (dir === undefined) || (dir !== undefined) !== (targets.length > 0)) {
    console.error(USAGE);
    process.exit(2);
}

const { setConfigFilePath } = await import('../src/util.js');
setConfigFilePath(path.join(ROOT, 'default', 'config.yaml'));
const { STORE_DIR } = await import('../src/user-stores.js');
const { processesHolding } = await import('../src/store-processes.js');

const users = dataRoot === undefined ? [] : fs.readdirSync(dataRoot, { withFileTypes: true })
    .filter(d => d.isDirectory() && fs.existsSync(path.join(dataRoot, d.name, STORE_DIR)))
    .map(d => d.name)
    .sort();
const stores = dir === undefined ? users.map(handle => path.join(/** @type {string} */ (dataRoot), handle, STORE_DIR)) : [dir];
const holding = processesHolding(stores.map(store => fs.realpathSync(store)));
if (holding === null) {
    console.error('This system can\'t be checked for a running server, so nothing was read or written.');
    process.exit(1);
}
if (holding.length > 0) {
    console.error(`A store is open in process ${holding.join(', ')}: stop the server and run this again. Nothing was read or written.`);
    process.exit(1);
}

const { loadEngine } = await import('../engine/load.js');
const { LibraryEngine } = await import('../src/library-engine.js');
const { restoreConversions, restoreStoryStrings } = await import('../src/settings-model/story-string-restore.js');

const engine = loadEngine().binding;
/**
 * @param {string} store
 */
async function open(store) {
    if (write) return LibraryEngine.open(engine, store);
    const readOnly = await engine.Store.openReadOnly(store);
    return new LibraryEngine(readOnly, await readOnly.libraryNextId());
}

if (dir !== undefined) {
    const lib = await open(dir);
    try {
        const restored = await restoreStoryStrings(lib, targets, { write });
        for (const { name, change, warnings } of restored) {
            console.log(`${name}: story string of change ${change} ${write ? 'converted into its list' : 'to convert into its list'}; ${warnings.length ? 'leaves out:' : 'converts whole'}`);
            for (const warning of warnings) console.log(`  ${warning}`);
        }
    } catch (error) {
        console.error(`Refused, nothing written: ${error instanceof Error ? error.message : String(error)}`);
        process.exitCode = 1;
    } finally {
        await lib.close();
    }
} else {
    for (const [i, handle] of users.entries()) {
        const lib = await open(stores[i]);
        try {
            report(handle, await restoreConversions(lib, handle, { write }));
        } finally {
            await lib.close();
        }
    }
}
if (!write && process.exitCode === undefined) console.log('Dry run: nothing was written. Run again with --write to apply.');

/**
 * @param {string} handle
 * @param {import('../src/settings-model/story-string-restore.js').RestoredConversion[]} results
 */
function report(handle, results) {
    const count = (/** @type {string} */ state) => results.filter(r => r.state === state).length;
    console.log(`${handle}: ${results.length} conversion${results.length === 1 ? '' : 's'} found; ${count('convert')} ${write ? 'converted again' : 'to convert again'}, ${count('current')} already converted again, ${count('edited')} changed since and left as they are, ${count('lost')} with no story string to go back to`);
    for (const { conversion, state, now, next, edits, warnings } of results) {
        const { where, field, change, revertTo } = conversion;
        const head = `  ${where}, field ${JSON.stringify(field)}, converted by change ${change}`;
        if (state === 'lost') {
            console.log(`${head}: history holds no story string from before it; left as it is`);
            continue;
        }
        if (state === 'current') {
            console.log(`${head}: already converted again from change ${revertTo}; nothing to do`);
            continue;
        }
        if (state === 'edited') {
            console.log(`${head}: changed since by a user or session, so left as it is:`);
            for (const edit of edits) console.log(`    field ${JSON.stringify(edit.field)}, change ${edit.change}`);
            continue;
        }
        console.log(`${head}: ${write ? 'converted again' : 'to convert again'} from the story string of change ${revertTo}`);
        console.log(`    list now:   ${describe(now.prompts)}`);
        console.log(`    list after: ${describe(next?.prompts)}`);
        if (warnings.length === 0) console.log('    converts whole');
        for (const warning of warnings) console.log(`    leaves out: ${warning}`);
    }
}

/**
 * @param {unknown} list
 */
function describe(list) {
    if (!Array.isArray(list)) return 'none';
    const prompts = /** @type {any[]} */ (list);
    const filled = prompts.filter(p => p.when?.not?.empty !== undefined).length;
    const otherwise = prompts.filter(p => p.when?.empty !== undefined).length;
    const other = prompts.filter(p => p.when !== undefined).length - filled - otherwise;
    const count = (/** @type {number} */ n, /** @type {string} */ one, /** @type {string} */ many) => `${n} ${n === 1 ? one : many}`;
    const parts = [count(prompts.length, 'entry', 'entries'), count(prompts.filter(p => p.marker).length, 'marker', 'markers'), `${filled} sent only while their part isn't empty`, `${otherwise} only while one is empty`];
    if (other) parts.push(`${other} with another condition`);
    return parts.join(', ');
}
