import fs from 'node:fs';
import path from 'node:path';

import { getAllUserHandles, getUserDirectories } from './users.js';

const STATS_FILE = 'stats.json';
export const STATS_BACKUP_FILE = 'stats.pre-derived.json';

/**
 * Backs up a user's old stats file to `STATS_BACKUP_FILE`; never overwrites an existing backup.
 * @param {string} root user data root
 */
export function keepOldStatsFile(root) {
    const from = path.join(root, STATS_FILE);
    const to = path.join(root, STATS_BACKUP_FILE);
    if (!fs.existsSync(from) || fs.existsSync(to)) return;
    try {
        fs.copyFileSync(from, to, fs.constants.COPYFILE_EXCL);
    } catch (error) {
        if (error?.code !== 'EEXIST') console.error(`cannot back up ${STATS_FILE} of ${root} to ${STATS_BACKUP_FILE}:`, error);
    }
}

/**
 * `keepOldStatsFile` for every user.
 */
export async function keepOldStatsFiles() {
    try {
        for (const handle of await getAllUserHandles()) {
            keepOldStatsFile(getUserDirectories(handle).root);
        }
    } catch (error) {
        console.error('cannot back up old stats files:', error);
    }
}
