import fs from 'node:fs';
import path from 'node:path';

import { sleepSync } from 'bun';

import { testEngine } from './test-engines.js';

const BLOCK = 4096;
const STRETCH = 100 * BLOCK;

/**
 * A text long enough that `damageText` spoils only its own record: the log is checked in blocks of 4 KB.
 * @param {string} mark
 */
export const damageable = mark => `${'x'.repeat(6000)}<${mark}>${'x'.repeat(6000)}`;

/**
 * The log's last file and its length when `dropRepairData` last ran, by store directory.
 * @type {Map<string, string>}
 */
const dropped = new Map();

/**
 * Deletes what the engine could repair a store's record log from. The engine writes it in the background, so this waits
 * until it covers the whole log, or a file could appear after the deletion.
 * @param {string} dir the store's directory
 */
export function dropRepairData(dir) {
    const names = () => fs.readdirSync(dir);
    const last = names().filter(f => /^log-.*\.blk$/u.test(f)).sort().at(-1);
    if (!last) return;
    const { size } = fs.statSync(path.join(dir, last));
    const at = `${last} ${size}`;
    if (dropped.get(dir) !== at) {
        const wanted = size % STRETCH;
        const covered = () => names().some(f => f.startsWith('copy-') && fs.statSync(path.join(dir, f)).size === wanted);
        for (let i = 0; wanted > 0 && !covered(); i++) {
            if (i === 5000) throw new Error(`${last} got no copy of its last ${wanted} bytes`);
            sleepSync(1);
        }
    }
    dropped.set(dir, at);
    for (const name of names().filter(f => /^(copy|parity)-/u.test(f))) fs.rmSync(path.join(dir, name));
}

/**
 * Changes a byte of each copy of `damageable(mark)` in a user's record log, as a failing disk would, and by default
 * more of the disk than the engine can repair.
 * @param {{ root: string }} user
 * @param {string} mark
 * @param {{ repairable?: boolean }} [o]
 * @returns {number} how many copies there were
 */
export function damageText(user, mark, { repairable = false } = {}) {
    const dir = path.join(user.root, 'store');
    if (!repairable) dropRepairData(dir);
    const wanted = Buffer.from(`<${mark}>`);
    let damaged = 0;
    for (const name of fs.readdirSync(dir).filter(f => /^log-.*\.blk$/u.test(f))) {
        const file = path.join(dir, name);
        const bytes = fs.readFileSync(file);
        const handle = fs.openSync(file, 'r+');
        for (let at = bytes.indexOf(wanted); at !== -1; at = bytes.indexOf(wanted, at + 1)) {
            fs.writeSync(handle, Buffer.from([bytes[at + 1] ^ 1]), 0, 1, at + 1);
            damaged++;
        }
        fs.closeSync(handle);
    }
    testEngine().forgetRecords();
    return damaged;
}
