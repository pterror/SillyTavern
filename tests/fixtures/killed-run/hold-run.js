import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { testTmpdir } from '../../util/temp-run-root.js';

const HANG = 'setInterval(() => {}, 1e6)';

/**
 * Makes a temp dir in the run, starts a child and a child it waits on, tells them in `ST_TEST_KILLED_OUT`, then
 * hangs blocked on the waited child until the run is killed.
 * @param {string} name
 */
export function holdRun(name) {
    const out = /** @type {string} */ (process.env.ST_TEST_KILLED_OUT);
    const dir = fs.mkdtempSync(path.join(testTmpdir(), 'held-'));
    const child = spawn(process.execPath, ['-e', HANG], { stdio: 'ignore' });
    const waitedPidFile = path.join(out, `${name}.waited`);
    const told = { runRoot: process.env.ST_TEST_RUN_ROOT, dir, parent: process.ppid, pids: [process.pid, child.pid], waitedPidFile };
    fs.writeFileSync(path.join(out, `${name}.tmp`), JSON.stringify(told));
    fs.renameSync(path.join(out, `${name}.tmp`), path.join(out, `${name}.json`));
    execFileSync(process.execPath, ['-e', `require('fs').writeFileSync(${JSON.stringify(waitedPidFile)}, String(process.pid)); ${HANG}`]);
}
