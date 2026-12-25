/**
 * @typedef {{ book: string, entry: string }} EntryTarget where an entry opens: `entry` is the id of its place in `book`
 * @typedef {Omit<import('./activation-record.js').RecordEntry, 'ref'> & { ref: EntryTarget | null }} ResolvedEntry
 * @typedef {{ entries: ResolvedEntry[], cut: { ref: EntryTarget | null, reason: 'budget' | 'chance' | 'group' }[] }} ResolvedActivationRecord
 */

/**
 * Where recorded entries are now: in the lorebook they were read from, else in another that has them, else null.
 * @param {any} store the engine's
 * @param {import('./activation-record.js').EntryRef[]} refs
 * @returns {Promise<(EntryTarget | null)[]>}
 */
export async function resolveActivationReferences(store, refs) {
    if (!refs.length) return [];
    /** @type {{ place: bigint, book: bigint }[][]} */
    const places = await store.worldQuery('entryPlaces', { entries: refs.map(ref => BigInt(ref.entry)) });
    return refs.map((ref, i) => {
        const at = places[i].find(place => String(place.book) === ref.book) ?? places[i][0];
        return at ? { book: String(at.book), entry: String(at.place) } : null;
    });
}

/**
 * The record of the entries that came up for a message, as it was written.
 * @param {import('../user-stores.js').UserStore} store
 * @param {string} message
 * @returns {Promise<import('./activation-record.js').ActivationRecord | null>}
 */
export async function activationRecordOf(store, message) {
    const [id] = await store.chats.messageIds([message]);
    const stored = id === null ? undefined : (await store.chats.stored([id])).get(id);
    if (!stored) return null;
    const [content] = await store.chats.decoded([stored]);
    return content?.extra?.activations ?? null;
}

/**
 * Entries that are gone keep their index (ref null), so `via` stays aligned.
 * @param {any} store the engine's
 * @param {import('./activation-record.js').ActivationRecord} record
 * @returns {Promise<ResolvedActivationRecord>}
 */
export async function resolvedActivations(store, { entries, cut }) {
    const targets = await resolveActivationReferences(store, [...entries, ...cut].map(entry => entry.ref));
    return {
        entries: entries.map((entry, i) => ({ ...entry, ref: targets[i] })),
        cut: cut.map((entry, i) => ({ ...entry, ref: targets[entries.length + i] })),
    };
}
