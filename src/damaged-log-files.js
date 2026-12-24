const LOOK_EVERY_MS = 60_000;

/** @param {number} n */
const counted = (n, /** @type {string} */ noun) => `${n} ${noun}${n === 1 ? '' : 's'}`;

/**
 * @param {{ file: string, records?: number, atLeast: boolean, offsets: number[] }} damaged one of the engine's
 *   `damagedLogFiles`
 */
export function damagedFileLine({ file, records, atLeast, offsets }) {
    return records === undefined
        ? `record log file ${file} is damaged: records in at least ${counted(offsets.length, 'place')} can't be read.`
        : `record log file ${file} was damaged before it had checksums: ${atLeast ? 'at least ' : ''}${counted(records, 'record')} in it may be wrong.`;
}

/** @param {{ file: string, blocks: number, written: boolean }} repaired one of the engine's `repairedLogFiles` */
export function repairedFileLine({ file, blocks, written }) {
    const found = `record log file ${file} had ${counted(blocks, 'damaged block')}.`;
    return written
        ? `${found} The data was repaired, but the disk may be failing.`
        : `${found} The data can still be read, but the repair couldn't be saved to the disk, which may be failing.`;
}

/**
 * Logs a line for each damaged file of a store's record log, once, and for each repaired one, again when more of it is
 * repaired: those known now, and later ones as the engine finds them, which it does in the background and as records
 * are read.
 * @param {any} store
 * @param {string} handle
 * @param {{ everyMs?: number }} [o]
 * @returns {() => void} stops it; call it before closing the store
 */
export function logDamagedFiles(store, handle, { everyMs = LOOK_EVERY_MS } = {}) {
    const logged = new Set();
    /** @type {Map<string, string>} */
    const repairs = new Map();
    const look = () => {
        const { damagedLogFiles, repairedLogFiles } = store.stats();
        for (const damaged of damagedLogFiles) {
            if (logged.has(damaged.file)) continue;
            logged.add(damaged.file);
            console.error(`[user-stores] ${handle}: ${damagedFileLine(damaged)}`);
        }
        for (const repaired of repairedLogFiles) {
            const line = repairedFileLine(repaired);
            if (repairs.get(repaired.file) === line) continue;
            repairs.set(repaired.file, line);
            console.warn(`[user-stores] ${handle}: ${line}`);
        }
    };
    look();
    const timer = setInterval(look, everyMs);
    timer.unref();
    return () => clearInterval(timer);
}
