let tagClock = 0;

/** @type {Map<string, {pending: number, savedAt: number}>} */
const localTagChanges = new Map();

/**
 * @returns {number}
 */
export function tagFetchStamp() {
    return ++tagClock;
}

/** Per character/group key: stamp of the latest fetch the held tag ids came from. */
const heldTagReads = new Map();

/**
 * True if tag ids fetched at `fetchStamp` may replace the held ones: no local change is pending or saved after the
 * fetch, and the held ids don't come from a later fetch.
 * @param {string} key
 * @param {number|undefined} fetchStamp
 * @returns {boolean}
 */
export function isFetchedTagIdsCurrent(key, fetchStamp) {
    const read = heldTagReads.get(key);
    if (read !== undefined && !(fetchStamp !== undefined && read < fetchStamp)) return false;
    const change = localTagChanges.get(key);
    if (!change) return true;
    return change.pending === 0 && fetchStamp !== undefined && change.savedAt < fetchStamp;
}

/**
 * Records that the held tag ids for `key` now come from the fetch at `fetchStamp`.
 * @param {string} key
 * @param {number|undefined} fetchStamp
 */
export function heldTagIdsRead(key, fetchStamp) {
    if (fetchStamp === undefined) return;
    heldTagReads.set(key, Math.max(heldTagReads.get(key) ?? 0, fetchStamp));
}

/**
 * @param {string} key
 * @returns {() => void}
 */
export function beginLocalTagChange(key) {
    const change = localTagChanges.get(key) ?? { pending: 0, savedAt: 0 };
    change.pending++;
    localTagChanges.set(key, change);
    return () => {
        change.pending--;
        change.savedAt = ++tagClock;
    };
}
