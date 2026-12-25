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
        : `record log file ${file} is damaged: ${atLeast ? 'at least ' : ''}${counted(records, 'record')} in it may be wrong.`;
}

/** @param {{ file: string, offsets: number[] }} damaged one of the engine's `damagedRunFiles` */
export function damagedRunLine({ file, offsets }) {
    return `run file ${file} is damaged: ${counted(offsets.length, 'part')} of it can't be read or repaired.`;
}

/**
 * @param {{ file: string, blocks: number, written: boolean }} repaired one of the engine's `repairedLogFiles` or
 *   `repairedRunFiles`
 * @param {string} [kind]
 */
export function repairedFileLine({ file, blocks, written }, kind = 'record log file') {
    const found = `${kind} ${file} had ${counted(blocks, 'damaged block')}.`;
    return written
        ? `${found} The data was repaired, but the disk may be failing.`
        : `${found} The data can still be read, but the repair couldn't be saved to the disk, which may be failing.`;
}

/** @param {{ what: string, why: string }} failed one of the engine's `failedSteps` */
export function failedStepLine({ what, why }) {
    return `background work failed: ${what}: ${why}. It is tried again when the server next starts.`;
}

/**
 * Logs a line for each damaged file of a store's record log and runs, once, and for each repaired one, again when more
 * of it is repaired: those known now, and later ones as the engine finds them, which it does in the background and as
 * data is read. Logs each piece of the engine's background work that failed once, too.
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
        const { damagedLogFiles, repairedLogFiles, damagedRunFiles, repairedRunFiles, failedSteps } = store.stats();
        const damaged = [
            ...damagedLogFiles.map(d => [d.file, damagedFileLine(d)]),
            ...damagedRunFiles.map(d => [d.file, damagedRunLine(d)]),
            ...failedSteps.map(failed => [failedStepLine(failed), failedStepLine(failed)]),
        ];
        for (const [what, line] of damaged) {
            if (logged.has(what)) continue;
            logged.add(what);
            console.error(`[user-stores] ${handle}: ${line}`);
        }
        const repaired = [
            ...repairedLogFiles.map(r => [r.file, repairedFileLine(r)]),
            ...repairedRunFiles.map(r => [r.file, repairedFileLine(r, 'run file')]),
        ];
        for (const [file, line] of repaired) {
            if (repairs.get(file) === line) continue;
            repairs.set(file, line);
            console.warn(`[user-stores] ${handle}: ${line}`);
        }
    };
    look();
    const timer = setInterval(look, everyMs);
    timer.unref();
    return () => clearInterval(timer);
}
