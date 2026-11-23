// Every process a test run starts dies when the process that started it dies, however that one ends (SIGKILL
// included): on Linux each child is started under `setpriv --pdeathsig KILL`. A test run loads this module into each of
// its Node processes (`openRunRoot` adds it to `NODE_OPTIONS`), so the binding holds down the whole tree: runner,
// workers, the servers and helpers the tests start, and theirs.
//
// The kernel sends the signal when the *thread* that forked the child exits, so a child started from a worker thread
// dies with that thread.
import childProcess from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { syncBuiltinESMExports } from 'node:module';

const INSTALLED = Symbol.for('st.test.boundChildren');

/**
 * @returns {string | null}
 */
function findSetpriv() {
    for (const dir of (process.env.PATH ?? '').split(path.delimiter)) {
        if (!dir) continue;
        const candidate = path.join(dir, 'setpriv');
        try {
            fs.accessSync(candidate, fs.constants.X_OK);
            return candidate;
        } catch {
            // not in this directory
        }
    }
    return null;
}

/**
 * @param {string} file
 * @param {readonly string[]} args
 * @returns {string[]}
 */
const boundArgs = (file, args) => ['--pdeathsig', 'KILL', '--', file, ...args];

/**
 * `(file, args?, options?)` as the sync spawners take it.
 * @param {any[]} call
 * @returns {[string, string[], any]}
 */
function normalize([file, args, options]) {
    return Array.isArray(args) ? [file, [...args], options ?? {}] : [file, [], args ?? {}];
}

/**
 * @param {string} file
 * @param {string[]} args
 * @param {any} options
 * @returns {[string, string[], any]}
 */
function withoutShell(file, args, options) {
    if (!options.shell) return [file, args, options];
    const shell = typeof options.shell === 'string' ? options.shell : '/bin/sh';
    return [shell, ['-c', [file, ...args].join(' ')], { ...options, shell: false }];
}

function install() {
    const prototype = /** @type {any} */ (childProcess.ChildProcess.prototype);
    if (process.platform !== 'linux' || prototype[INSTALLED]) return;
    const setpriv = findSetpriv();
    if (!setpriv) {
        throw new Error('A test run on Linux needs `setpriv` (util-linux) to bind the processes it starts to their parents');
    }
    prototype[INSTALLED] = true;

    // `spawn`, `fork`, `exec` and `execFile` all start their child here, with the shell already resolved into `file`.
    const spawn = prototype.spawn;
    prototype.spawn = function (/** @type {any} */ options) {
        return spawn.call(this, { ...options, file: setpriv, args: [setpriv, ...boundArgs(options.file, options.args.slice(1))] });
    };

    const { spawnSync, execFileSync } = childProcess;
    childProcess.spawnSync = /** @type {any} */ (function (/** @type {any[]} */ ...call) {
        const [file, args, options] = withoutShell(...normalize(call));
        return spawnSync(setpriv, boundArgs(file, args), options);
    });
    childProcess.execFileSync = /** @type {any} */ (function (/** @type {any[]} */ ...call) {
        const [file, args, options] = withoutShell(...normalize(call));
        return execFileSync(setpriv, boundArgs(file, args), options);
    });
    childProcess.execSync = /** @type {any} */ (function (/** @type {string} */ command, /** @type {any} */ options = {}) {
        const shell = typeof options.shell === 'string' ? options.shell : '/bin/sh';
        return execFileSync(setpriv, boundArgs(shell, ['-c', command]), { ...options, shell: false });
    });
    syncBuiltinESMExports();
}

install();
