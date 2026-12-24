import fs from 'node:fs';
import path from 'node:path';

/**
 * A text long enough that `damageText` spoils only its own record: the log is checked in blocks of 4 KB.
 * @param {string} mark
 */
export const damageable = mark => `${'x'.repeat(6000)}<${mark}>${'x'.repeat(6000)}`;

/**
 * Changes a byte of each copy of `damageable(mark)` in a user's record log, as a failing disk would.
 * @param {{ root: string }} user
 * @param {string} mark
 * @returns {number} how many copies there were
 */
export function damageText(user, mark) {
    const dir = path.join(user.root, 'store');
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
    return damaged;
}
