import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';

/**
 * The processes other than this one with a file under one of `dirs` open, from Linux's /proc; null where that can't be
 * read. The store has no lock of its own, and a running server holds every store open.
 * @param {string[]} dirs real paths
 * @returns {string[] | null}
 */
export function processesHolding(dirs) {
    if (process.platform !== 'linux' || !fs.existsSync('/proc/self/fd')) return null;
    const own = String(process.pid);
    const holding = [];
    for (const pid of fs.readdirSync('/proc')) {
        if (!/^\d+$/.test(pid) || pid === own) continue;
        let fds;
        try {
            fds = fs.readdirSync(`/proc/${pid}/fd`);
        } catch {
            continue;
        }
        const holds = fds.some(fd => {
            try {
                const target = fs.readlinkSync(`/proc/${pid}/fd/${fd}`);
                return dirs.some(dir => target === dir || target.startsWith(dir + path.sep));
            } catch {
                return false;
            }
        });
        if (holds) holding.push(pid);
    }
    return holding;
}
