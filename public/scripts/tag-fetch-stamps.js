let tagClock = 0;

/** @type {Map<string, {pending: number, savedAt: number}>} */
const localTagChanges = new Map();

/**
 * @returns {number}
 */
export function tagFetchStamp() {
    return ++tagClock;
}

/** The stamp of the latest fetch each held character's or group's tag ids were taken from, by key. */
const heldTagReads = new Map();

/**
 * Whether tag ids fetched at `fetchStamp` are newer than what the tab holds for the key: no local change is pending
 * or was saved since, and the held ones weren't taken from a later fetch.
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
 * The held character's or group's tag ids are now the ones a fetch at `fetchStamp` read.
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
