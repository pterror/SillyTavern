/** @type {Map<string, string>} */
const mergedTagTargets = new Map();

/**
 * @param {unknown} merged
 */
export function takeInMergedTags(merged) {
    if (!merged || typeof merged !== 'object') return;
    for (const [id, target] of Object.entries(merged)) {
        if (typeof target === 'string' && target !== id) mergedTagTargets.set(id, target);
    }
}

/**
 * @param {string} id
 * @returns {string}
 */
export function mergedTagTarget(id) {
    return mergedTagTargets.get(id) ?? id;
}

/**
 * @param {string[]} tagIds
 * @returns {{ id: string, displayedId: string }[]}
 */
export function displayedTagIds(tagIds) {
    /** @type {Set<string>} */
    const seen = new Set();
    /** @type {{ id: string, displayedId: string }[]} */
    const displayedTags = [];
    for (const id of tagIds) {
        const displayedId = typeof id === 'string' ? mergedTagTarget(id) : id;
        if (seen.has(displayedId)) continue;
        seen.add(displayedId);
        displayedTags.push({ id, displayedId });
    }
    return displayedTags;
}

/**
 * @param {{ deletedIds?: unknown[], merged?: Record<string, unknown> }} tagLookup
 * @returns {{ id: string, replaceWithId?: string }[]}
 */
export function deletedAndMergedTags(tagLookup) {
    /** @type {{ id: string, replaceWithId?: string }[]} */
    const drops = (Array.isArray(tagLookup.deletedIds) ? tagLookup.deletedIds : []).map(id => ({ id: String(id) }));
    for (const [id, target] of Object.entries(tagLookup.merged ?? {})) {
        if (typeof target === 'string') drops.push({ id, replaceWithId: target });
    }
    return drops;
}

export function clearMergedTags() {
    mergedTagTargets.clear();
}
