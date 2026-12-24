import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import yaml from 'yaml';

import './bound-children.js';

// Run root path: `<base>/st-test-run-<pid>-<start>-<kind>-<random>`, where pid and start (on Linux, clock ticks since
// boot from `/proc/<pid>/stat`) identify the owning process, so a reused pid doesn't pass for the owner. The Rust
// tests (`engine/test-run-root`) create and sweep run roots with the same name format and base.
const PREFIX = 'st-test-run-';
const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const boundChildren = path.join(path.dirname(fileURLToPath(import.meta.url)), 'bound-children.js');
// tmpfs keeps run files off the disk, and is the same path for every shell regardless of TMPDIR.
const SHM = '/dev/shm';

/**
 * @param {number} pid
 * @returns {string | null} the process start time, or null if it isn't running or there is no `/proc`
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
 * Kills the leftover processes of the run at `runRoot`, found by `ST_TEST_RUN_ROOT=<runRoot>` in their environment.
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
 * Removes run roots whose owner process is dead, killing their leftover processes.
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
 * Writes `<runRoot>/config.yaml`: default/config.yaml with `dataRoot` set to `<runRoot>/data`.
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
 * Creates the run root once per run and exports it as `ST_TEST_RUN_ROOT`; later calls in the run return it. Its
 * `config.yaml` and `data` are the only config and data root the run may use, and `TMPDIR` points into it. Adds
 * `bound-children.js` to `BUN_OPTIONS`. The opening process removes it with `closeRunRoot`; roots of dead owners are
 * removed, with their leftover processes, by the next `openRunRoot`.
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
    process.env.BUN_OPTIONS = `${process.env.BUN_OPTIONS ?? ''} --preload=${boundChildren}`.trim();
    return runRoot;
}

/**
 * @returns {string} the run root, where tests create all temp dirs
 */
export function testTmpdir() {
    const runRoot = process.env.ST_TEST_RUN_ROOT;
    if (!runRoot) {
        throw new Error('ST_TEST_RUN_ROOT is not set: run tests through their suite (`bun test`, playwright, `vp test`)');
    }
    return runRoot;
}

/**
 * @param {string} name
 * @returns {string} `node_modules/.cache/st-tests/<name>`, for test data kept between runs
 */
export function testCacheDir(name) {
    return path.join(repoRoot, 'node_modules', '.cache', 'st-tests', name);
}

/**
 * Sets `globalThis.DATA_ROOT` to the run's data root; assigning a path outside `runRoot` throws.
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
