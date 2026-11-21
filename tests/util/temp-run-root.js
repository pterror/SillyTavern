import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import yaml from 'yaml';

const PREFIX = 'st-test-run-';
const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
// A tmpfs keeps the run's files off the disk.
const SHM = '/dev/shm';

/**
 * @param {number} pid
 * @returns {boolean}
 */
function isAlive(pid) {
    try {
        process.kill(pid, 0);
        return true;
    } catch (error) {
        return /** @type {NodeJS.ErrnoException} */ (error).code === 'EPERM';
    }
}

/**
 * @param {string} base
 */
function removeDeadRunRoots(base) {
    for (const name of fs.readdirSync(base)) {
        const match = name.startsWith(PREFIX) ? /^(\d+)-/.exec(name.slice(PREFIX.length)) : null;
        if (match && !isAlive(Number(match[1]))) {
            fs.rmSync(path.join(base, name), { recursive: true, force: true });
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
 * `data` are the only config and data root the run may use.
 * @param {string} kind
 * @returns {string}
 */
export function openRunRoot(kind) {
    const open = process.env.ST_TEST_RUN_ROOT;
    if (open) {
        return open;
    }
    const realTmp = os.tmpdir();
    const base = runRootBase();
    removeDeadRunRoots(base);
    const runRoot = fs.mkdtempSync(path.join(base, `${PREFIX}${process.pid}-${kind}-`));
    writeRunConfig(runRoot);
    process.env.ST_TEST_RUN_ROOT = runRoot;
    process.env.ST_TEST_REAL_TMPDIR = realTmp;
    process.env.TMPDIR = runRoot;
    return runRoot;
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
 * @returns {string}
 */
export function realTmpdir() {
    return process.env.ST_TEST_REAL_TMPDIR ?? os.tmpdir();
}

/**
 * @param {string} runRoot
 */
export function closeRunRoot(runRoot) {
    fs.rmSync(runRoot, { recursive: true, force: true });
}
