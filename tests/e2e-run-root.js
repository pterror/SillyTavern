import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { closeRunRoot } from './util/temp-run-root.js';

export const FAILED_MARKER = 'E2E-FAILED';
export const WORKER_DONE_MARKER = 'E2E-WORKER-DONE';
export const SEED_DONE_MARKER = 'E2E-SEED-DONE';

/**
 * Where a run that did not pass leaves, for each worker root that failed or did not finish, what tells why: the failed
 * tests and the logs the server wrote, not the store. It holds the latest run's only: each run empties it first.
 */
export const KEPT_ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), 'test-results', 'run-roots');

/**
 * @param {string} runRoot
 * @returns {string[]}
 */
function rootsToKeep(runRoot) {
    const seed = path.join(runRoot, 'seed');
    if (fs.existsSync(seed) && !fs.existsSync(path.join(seed, SEED_DONE_MARKER))) {
        return [seed];
    }
    return fs.readdirSync(runRoot)
        .filter(name => name.startsWith('worker-'))
        .map(name => path.join(runRoot, name))
        .filter(root => fs.existsSync(path.join(root, FAILED_MARKER))
            || !fs.existsSync(path.join(root, WORKER_DONE_MARKER)));
}

/**
 * @param {string} root
 * @returns {string[]} the files of the root that say what happened in it
 */
function filesTelling(root) {
    return fs.readdirSync(root, { withFileTypes: true })
        .filter(entry => entry.isFile() && (entry.name === FAILED_MARKER || entry.name.endsWith('.log')))
        .map(entry => entry.name);
}

/**
 * @param {string} runRoot
 */
function closeE2ERunRoot(runRoot) {
    if (!fs.existsSync(runRoot)) {
        return;
    }
    const keep = rootsToKeep(runRoot);
    if (keep.length > 0) {
        const lines = keep.map(root => {
            const destination = path.join(KEPT_ROOT, path.basename(root));
            fs.mkdirSync(destination, { recursive: true });
            for (const name of filesTelling(root)) {
                fs.copyFileSync(path.join(root, name), path.join(destination, name));
            }
            const failedPath = path.join(root, FAILED_MARKER);
            const why = fs.existsSync(failedPath)
                ? fs.readFileSync(failedPath, 'utf8').trim().split('\n').map(line => `    ${line}`).join('\n')
                : path.basename(root) === 'seed'
                    ? '    (the seed did not finish building)'
                    : '    (no test failed here; the worker did not finish)';
            return `  ${destination}\n${why}`;
        });
        console.log(`e2e run did not pass; kept for inspection:\n${lines.join('\n')}`);
    }
    closeRunRoot(runRoot);
}

/**
 * @param {string} runRoot
 */
export function closeE2ERunRootOnExit(runRoot) {
    fs.rmSync(KEPT_ROOT, { recursive: true, force: true });
    process.on('exit', () => closeE2ERunRoot(runRoot));
}
