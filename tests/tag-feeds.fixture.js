/* global BigInt */

/** @typedef {import('../src/library-engine.js').LibraryEngine} LibraryEngine */

/**
 * What the store tells of changed tags and assignments, for comparing it with the old store.
 * @param {LibraryEngine} library
 */
export function tagFeeds(library) {
    const place = (/** @type {unknown} */ seq) => (typeof seq === 'number' && Number.isSafeInteger(seq) && seq >= 0 ? seq : null);
    const definitions = async (/** @type {bigint[]} */ ids) => /** @type {any[]} */ ((await library.tags.definitions(ids)).filter(d => d !== null));

    /**
     * @param {'tags' | 'entities'} name
     * @param {unknown} sinceSeq
     * @param {number} limit
     */
    async function read(name, sinceSeq, limit) {
        const from = place(sinceSeq);
        const feed = await library.store.tagFeed(name, BigInt(from ?? 0), from === null ? 0 : limit);
        const end = Number(feed.end);
        if (from === null || from > end) return { seq: end, endSeq: end, reset: true, ids: [], hasMore: false };
        const entries = /** @type {{ pos: bigint, id: bigint }[]} */ (feed.entries);
        return { seq: Number(entries.at(-1)?.pos ?? from), endSeq: end, reset: false, ids: entries.map(entry => entry.id), hasMore: feed.more };
    }

    return {
        /**
         * Those of `ids` that are there, and those they were merged into.
         * @param {string[]} ids
         */
        async byIds(ids) {
            const states = await library.tags.status(ids);
            /** @type {Record<string, string>} */
            const merged = {};
            /** @type {string[]} */
            const deletedIds = [];
            ids.forEach((id, i) => {
                const state = states[i];
                if (state?.state === 'live') return;
                if (state?.into === undefined) deletedIds.push(id);
                else merged[id] = state.into;
            });
            const into = await library.tags.status([...new Set(Object.values(merged))].filter(id => !ids.includes(id)));
            const live = [...states, ...into].flatMap(status => (status?.state === 'live' ? [status.id] : []));
            return { tags: await definitions(live), deletedIds, merged };
        },
        /**
         * @param {unknown} sinceSeq
         * @param {{ limit: number }} o
         */
        async changes(sinceSeq, { limit }) {
            const { seq, reset, ids, hasMore } = await read('tags', sinceSeq, limit);
            const keys = ids.length > 0 ? await library.store.tagKeys(ids) : [];
            const tags = await definitions(ids.filter((_, i) => keys[i]?.state === 'live'));
            const removed = keys.flatMap((/** @type {any} */ key) => (key && key.state !== 'live' ? [{ id: key.key, mergedInto: key.into ?? null }] : []));
            return { seq, reset, tags, removed, hasMore };
        },
        entitiesEnd: async () => (await read('entities', null, 0)).endSeq,
        /**
         * @param {unknown} sinceSeq
         * @param {{ limit: number }} o
         */
        async entityChanges(sinceSeq, { limit }) {
            const { ids, ...rest } = await read('entities', sinceSeq, limit);
            return { ...rest, ids: ids.map(String) };
        },
    };
}
