/**
 * Imported JSON can hold half a surrogate pair (`"\ud83d"`), which UTF-8, and so the store, can't. Replaces each with
 * U+FFFD, in property names too, before anything is compared with or derived from the text.
 * @param {any} value parsed JSON
 * @returns {any} `value` itself if nothing in it is broken
 */
export function wellFormed(value) {
    if (typeof value === 'string') return value.toWellFormed();
    if (typeof value !== 'object' || value === null) return value;
    if (Array.isArray(value)) {
        const repaired = value.map(wellFormed);
        return repaired.some((x, i) => x !== value[i]) ? repaired : value;
    }
    let changed = false;
    const repaired = Object.entries(value).map(([name, x]) => {
        const to = [wellFormed(name), wellFormed(x)];
        changed ||= to[0] !== name || to[1] !== x;
        return to;
    });
    return changed ? Object.fromEntries(repaired) : value;
}
