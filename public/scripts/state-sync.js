const DERIVED = new Set(['integrity']);

/**
 * @typedef {{ set: Record<string, unknown>, unset: string[] }} MetadataChanges
 */

/**
 * @param {Record<string, unknown> | null | undefined} metadata
 * @returns {Map<string, string>}
 */
export function baselineOf(metadata) {
    const baseline = new Map();
    for (const [key, value] of Object.entries(metadata ?? {})) {
        if (DERIVED.has(key) || value === undefined) continue;
        baseline.set(key, JSON.stringify(value));
    }
    return baseline;
}

/**
 * @param {Record<string, unknown>} metadata
 * @param {Map<string, string>} baseline
 * @returns {MetadataChanges | null}
 */
export function metadataChanges(metadata, baseline) {
    /** @type {MetadataChanges} */
    const changes = { set: {}, unset: [] };
    const current = baselineOf(metadata);
    for (const [key, json] of current) {
        if (baseline.get(key) !== json) changes.set[key] = metadata[key];
    }
    for (const key of baseline.keys()) {
        if (!current.has(key)) changes.unset.push(key);
    }
    return Object.keys(changes.set).length || changes.unset.length ? changes : null;
}

/**
 * @param {Map<string, string>} baseline
 * @param {MetadataChanges} changes
 * @returns {Map<string, string>}
 */
export function baselineAfter(baseline, changes) {
    const next = new Map(baseline);
    for (const [key, value] of Object.entries(changes.set)) next.set(key, JSON.stringify(value));
    for (const key of changes.unset) next.delete(key);
    return next;
}

/**
 * @param {Record<string, unknown>} target
 * @param {Record<string, unknown>} state
 */
export function replaceInPlace(target, state) {
    for (const key of Object.keys(target)) delete target[key];
    Object.assign(target, state);
}

/**
 * @param {Record<string, unknown>} target
 * @param {MetadataChanges} changes
 */
export function applyChanges(target, changes) {
    for (const [key, value] of Object.entries(changes.set)) target[key] = value;
    for (const key of changes.unset) delete target[key];
}

/**
 * @param {MetadataChanges | null} before
 * @param {MetadataChanges | null} after
 * @param {Record<string, unknown>} metadata
 * @returns {MetadataChanges | null}
 */
export function changesSince(before, after, metadata) {
    /** @type {MetadataChanges} */
    const out = { set: {}, unset: [] };
    const same = (/** @type {unknown} */ x, /** @type {unknown} */ y) => JSON.stringify(x) === JSON.stringify(y);
    for (const [key, value] of Object.entries(after?.set ?? {})) {
        if (!(before && Object.hasOwn(before.set, key) && same(before.set[key], value))) out.set[key] = value;
    }
    for (const key of after?.unset ?? []) {
        if (!before?.unset.includes(key)) out.unset.push(key);
    }
    for (const key of [...Object.keys(before?.set ?? {}), ...(before?.unset ?? [])]) {
        if ((after && Object.hasOwn(after.set, key)) || after?.unset.includes(key)) continue;
        if (Object.hasOwn(metadata, key) && metadata[key] !== undefined) out.set[key] = metadata[key];
        else out.unset.push(key);
    }
    return Object.keys(out.set).length || out.unset.length ? out : null;
}

/**
 * @param {MetadataChanges} changes
 * @returns {{ key: string, value?: unknown }[]}
 */
export function changeOps(changes) {
    return [
        ...Object.entries(changes.set).map(([key, value]) => ({ key, value })),
        ...changes.unset.map(key => ({ key })),
    ];
}
