/** @typedef {import('./library-engine.js').LibraryEngine} LibraryEngine */
/** @typedef {import('@st/usage-stats/protocol').Total} Total */
/** @typedef {import('@st/usage-stats/protocol').Figures} Figures */

/**
 * @param {LibraryEngine} lib
 * @param {number} limit of each list
 * @returns {Promise<Figures>}
 */
export async function libraryFigures(lib, limit) {
    /**
     * @param {Record<string, boolean>} within
     * @param {boolean} [fav]
     * @returns {Promise<Total>}
     */
    const total = async (within, fav) => {
        const page = await lib.query({ within, fav, limit: 0, includeRows: false });
        if (page === 'invalid-cursor') throw new Error('invalid cursor without a cursor');
        return { count: Number(page.total), approximate: !!page.approxTotal };
    };
    /** @param {string} sortField */
    const top = async sortField => {
        const page = await lib.query({ sortField, sortOrder: 'desc', limit, includeTotal: false });
        if (page === 'invalid-cursor') throw new Error('invalid cursor without a cursor');
        return (page.rows ?? []).map(({ item }) => {
            const { name, [sortField]: value } = /** @type {Record<string, any>} */ (item);
            return { name: String(name), value: Number(value) || 0 };
        });
    };
    const [characters, histories, favoriteCharacters, favoriteHistories, tags, added, chatted, byDataSize, byChatSize] = await Promise.all([
        total({ characters: true }),
        total({ histories: true }),
        total({ characters: true }, true),
        total({ histories: true }, true),
        lib.tags.query({ sort: 'by_entries', used: true, pageSize: limit, cursor: null, counts: true }),
        top('date_added'),
        top('date_last_chat'),
        top('data_size'),
        top('chat_size'),
    ]);
    if (tags === 'invalid-cursor') throw new Error('invalid cursor without a cursor');
    return {
        totals: { characters, histories, favoriteCharacters, favoriteHistories },
        tags: tags.rows.map(({ id, name }) => ({ name: String(name ?? id), value: tags.counts?.[/** @type {string} */ (id)] ?? 0 })),
        added,
        chatted: chatted.filter(({ value }) => value > 0),
        byDataSize,
        byChatSize,
    };
}
