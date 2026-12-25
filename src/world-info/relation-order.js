/**
 * The relations of one kind to one target, in order: `sources` have them.
 * @typedef {{ kind: number, target: bigint, sources: bigint[] }} RelationList
 */

/**
 * A `RelationList` in a world file, by the entries' uids.
 * @typedef {{ kind: number, target: string | number, entries: (string | number)[] }} RelationListInFile
 */

const isUid = (/** @type {unknown} */ uid) => (typeof uid === 'string' && uid !== '') || (Number.isSafeInteger(uid) && /** @type {number} */ (uid) >= 0);

/**
 * @param {unknown} value
 * @returns {value is RelationListInFile[]}
 */
export function isRelationOrder(value) {
    return Array.isArray(value) && value.every(list => typeof list === 'object' && list !== null
        && Number.isSafeInteger(list.kind) && isUid(list.target) && Array.isArray(list.entries) && list.entries.every(isUid));
}

/**
 * Lists with only one entry in the file have no order to keep, so they are left out.
 * @param {RelationList[]} lists
 * @param {(id: bigint) => string | number | undefined} uidOf
 * @returns {RelationListInFile[]}
 */
export function relationOrderForFile(lists, uidOf) {
    return lists.flatMap(({ kind, target, sources }) => {
        const targetUid = uidOf(target);
        const entries = sources.map(uidOf).filter(uid => uid !== undefined);
        return targetUid === undefined || entries.length < 2 ? [] : [{ kind, target: targetUid, entries }];
    });
}

/**
 * Indexes of a longest run of increasing numbers, not necessarily next to each other.
 * @param {number[]} numbers all different
 * @returns {Set<number>}
 */
function longestIncreasing(numbers) {
    /** @type {number[]} for each length, the index of the least number ending such a run */
    const ends = [];
    /** @type {number[]} */
    const before = [];
    numbers.forEach((number, i) => {
        let low = 0;
        let high = ends.length;
        while (low < high) {
            const middle = (low + high) >> 1;
            if (numbers[ends[middle]] < number) low = middle + 1; else high = middle;
        }
        before[i] = low === 0 ? -1 : ends[low - 1];
        ends[low] = i;
    });
    /** @type {Set<number>} */
    const found = new Set();
    for (let i = ends.length === 0 ? -1 : ends[ends.length - 1]; i !== -1; i = before[i]) found.add(i);
    return found;
}

/**
 * The fewest records that bring a list from the order `now` to `wanted`. What `wanted` leaves out goes last, in the
 * order it has; what isn't in the list is skipped.
 * @param {RelationList} now
 * @param {bigint[]} wanted
 * @returns {object[]}
 */
export function relationPlaces({ kind, target, sources }, wanted) {
    const at = new Map(sources.map((source, i) => [source, i]));
    const order = [...new Set([...wanted.filter(source => at.has(source)), ...sources])];
    const stay = longestIncreasing(order.map(source => /** @type {number} */ (at.get(source))));
    return order.flatMap((place, i) => (stay.has(i) ? [] : [{
        kind: 'relationPlace', place, relationKind: kind, target, first: i === 0, ...(i === 0 ? {} : { after: order[i - 1] }),
    }]));
}

/**
 * @param {unknown} relations as the store has them
 * @returns {{ kind: number, target: string }[]}
 */
function pairsOf(relations) {
    if (!Array.isArray(relations)) return [];
    return relations.flatMap(relation => (Number.isSafeInteger(relation?.kind) && typeof relation.targetEntry === 'string'
        ? [{ kind: relation.kind, target: relation.targetEntry }]
        : []));
}

/**
 * The lists as they are once the entries are written in turn: a relation an entry already had keeps its place, a new
 * one goes last.
 * @param {RelationList[]} stored
 * @param {{ id: bigint, before: unknown, after: unknown }[]} written every entry of the book, with its relations as the
 *   store has them before and after the write
 * @returns {RelationList[]}
 */
export function relationListsAfter(stored, written) {
    const pairKey = (/** @type {number} */ kind, /** @type {string | bigint} */ target) => `${kind}:${target}`;
    /** @type {Map<string, RelationList>} */
    const lists = new Map();
    /** @type {Map<string, bigint[]>} the keys of `lists` */
    const added = new Map();
    const storedOrder = new Map(stored.map(({ kind, target, sources }) => [pairKey(kind, target), new Map(sources.map((source, i) => [source, i]))]));
    for (const { id, before, after } of written) {
        const had = new Set(pairsOf(before).map(({ kind, target }) => pairKey(kind, target)));
        for (const { kind, target } of pairsOf(after)) {
            const key = pairKey(kind, target);
            const list = lists.get(key) ?? { kind, target: BigInt(target), sources: [] };
            lists.set(key, list);
            const news = added.get(key) ?? [];
            added.set(key, news);
            const goesTo = had.has(key) ? list.sources : news;
            if (goesTo.at(-1) !== id) goesTo.push(id);
        }
    }
    return [...lists].map(([key, list]) => {
        const at = storedOrder.get(key);
        if (at) list.sources.sort((a, b) => (at.get(a) ?? Infinity) - (at.get(b) ?? Infinity) || 0);
        return { ...list, sources: list.sources.concat(added.get(key) ?? []) };
    });
}
