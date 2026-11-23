import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import yaml from 'yaml';

import './bound-children.js';

// A run root is `<base>/st-test-run-<pid>-<start>-<kind>-<random>`, named for the process that owns it: its pid and,
// on Linux, its start time in clock ticks since boot (`/proc/<pid>/stat`), so a reused pid is not taken for the owner.
// The Rust tests (`core/test-run-root`) make and sweep run roots under the same name and base.
const PREFIX = 'st-test-run-';
const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const boundChildren = pathToFileURL(path.join(path.dirname(fileURLToPath(import.meta.url)), 'bound-children.js')).href;
// A tmpfs keeps the run's files off the disk, and is one place for every shell however its TMPDIR is set.
const SHM = '/dev/shm';

/**
 * @param {number} pid
 * @returns {string | null} the process's start time, or null when it is not running or the system has no `/proc`
 */
function startTime(pid) {
    try {
        const stat = fs.readFileSync(`/proc/${pid}/stat`, 'utf8');
        return stat.slice(stat.lastIndexOf(')') + 2).split(' ')[19] ?? null;
    } catch {
        return null;
    }
}

const hasProc = process.platform === 'linux';

/**
 * @param {number} pid
 * @param {string} start
 * @returns {boolean}
 */
function isAlive(pid, start) {
    if (hasProc) {
        return startTime(pid) === start;
    }
    try {
        process.kill(pid, 0);
        return true;
    } catch (error) {
        return /** @type {NodeJS.ErrnoException} */ (error).code === 'EPERM';
    }
}

/**
 * Kills each process left of the run whose root this is: every one started in a run has the root in its environment.
 * @param {string} runRoot
 */
function killProcessesOf(runRoot) {
    if (!hasProc) return;
    const entry = Buffer.from(`ST_TEST_RUN_ROOT=${runRoot}\0`);
    for (const name of fs.readdirSync('/proc')) {
        if (!/^\d+$/.test(name)) continue;
        let environ;
        try {
            environ = fs.readFileSync(`/proc/${name}/environ`);
        } catch {
            continue;
        }
        const at = environ.indexOf(entry);
        if (at === 0 || (at > 0 && environ[at - 1] === 0)) {
            try {
                process.kill(Number(name), 'SIGKILL');
            } catch {
                // exited meanwhile
            }
        }
    }
}

/**
 * Removes every run root whose owner is no longer running, and the processes left of its run.
 */
function removeDeadRunRoots() {
    const base = runRootBase();
    for (const name of fs.readdirSync(base)) {
        const match = name.startsWith(PREFIX) ? /^(\d+)-(\d+)-/.exec(name.slice(PREFIX.length)) : null;
        if (match && !isAlive(Number(match[1]), match[2])) {
            const runRoot = path.join(base, name);
            killProcessesOf(runRoot);
            fs.rmSync(runRoot, { recursive: true, force: true });
        }
    }
}

/**
 * @returns {string}
 */
function runRootBase() {
    try {
        fs.accessSync(SHM, fs.constants.W_OK);
        return SHM;
    } catch {
        return os.tmpdir();
    }
}

/**
 * @param {string} root
 * @param {string} target
 * @returns {boolean}
 */
export function isWithin(root, target) {
    const relative = path.relative(root, target);
    return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
}

/**
 * The run's config: the default config with its data root in the run.
 * @param {string} runRoot
 * @returns {string} the run's data root
 */
function writeRunConfig(runRoot) {
    const dataRoot = runDataRoot(runRoot);
    fs.mkdirSync(dataRoot);
    const config = yaml.parseDocument(fs.readFileSync(path.join(repoRoot, 'default', 'config.yaml'), 'utf8'));
    config.set('dataRoot', dataRoot);
    fs.writeFileSync(path.join(runRoot, 'config.yaml'), config.toString());
    return dataRoot;
}

/**
 * @param {string} runRoot
 * @returns {string}
 */
export function runDataRoot(runRoot) {
    return path.join(runRoot, 'data');
}

/**
 * Opens the run's root once per run; `ST_TEST_RUN_ROOT` names it to every process of the run. Its `config.yaml` and
 * `data` are the only config and data root the run may use, and every temp dir of the run is under it (`TMPDIR`).
 * Every Node process of the run loads `bound-children.js`. The process that opens it removes it when the run ends
 * (`closeRunRoot`); one whose owner died is removed, with what is left of its run, by the next run to open one.
 * @param {string} kind
 * @returns {string}
 */
export function openRunRoot(kind) {
    const open = process.env.ST_TEST_RUN_ROOT;
    if (open) {
        return open;
    }
    removeDeadRunRoots();
    const runRoot = fs.mkdtempSync(path.join(runRootBase(), `${PREFIX}${process.pid}-${startTime(process.pid) ?? 0}-${kind}-`));
    writeRunConfig(runRoot);
    process.env.ST_TEST_RUN_ROOT = runRoot;
    process.env.TMPDIR = runRoot;
    process.env.NODE_OPTIONS = `${process.env.NODE_OPTIONS ?? ''} --import=${boundChildren}`.trim();
    return runRoot;
}

/**
 * @returns {string} the run's root, the place for every temp dir a test makes
 */
export function testTmpdir() {
    const runRoot = process.env.ST_TEST_RUN_ROOT;
    if (!runRoot) {
        throw new Error('A test makes its temp dirs in its run\'s root: run it through its suite (jest, `pnpm test:src`, playwright, `vp test`)');
    }
    return runRoot;
}

/**
 * @param {string} name
 * @returns {string} the checkout's one place for what the tests keep between runs, by name
 */
export function testCacheDir(name) {
    return path.join(repoRoot, 'node_modules', '.cache', 'st-tests', name);
}

/**
 * Makes `globalThis.DATA_ROOT` the run's data root, and refuses one outside the run's root.
 * @param {string} runRoot
 */
export function guardDataRoot(runRoot) {
    let dataRoot = runDataRoot(runRoot);
    Object.defineProperty(globalThis, 'DATA_ROOT', {
        configurable: true,
        enumerable: true,
        get: () => dataRoot,
        set: (value) => {
            const resolved = path.resolve(String(value));
            if (!isWithin(runRoot, resolved)) {
                throw new Error(`A test run's data root must be under its run root ${runRoot}, not ${resolved}`);
            }
            dataRoot = value;
        },
    });
}

/**
 * @param {string} runRoot
 */
export function closeRunRoot(runRoot) {
    fs.rmSync(runRoot, { recursive: true, force: true });
}
