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

/**
 * Logs a line for each damaged file of a store's record log, once: those known now, and later ones as the engine finds
 * them, which it does in the background and as records are read.
 * @param {any} store
 * @param {string} handle
 * @param {{ everyMs?: number }} [o]
 * @returns {() => void} stops it; call it before closing the store
 */
export function logDamagedFiles(store, handle, { everyMs = LOOK_EVERY_MS } = {}) {
    const logged = new Set();
    const look = () => {
        for (const damaged of store.stats().damagedLogFiles) {
            if (logged.has(damaged.file)) continue;
            logged.add(damaged.file);
            console.error(`[user-stores] ${handle}: ${damagedFileLine(damaged)}`);
        }
    };
    look();
    const timer = setInterval(look, everyMs);
    timer.unref();
    return () => clearInterval(timer);
}
