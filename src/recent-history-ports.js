import { NO_CHAT, NO_MESSAGE, refusedFor } from './chat-refusals.js';
import { chatsShown, historyNamed } from './chats-shown.js';
import { pin, pins, unpin } from './pins.js';
import { userStore } from './user-stores.js';

/**
 * @typedef {import('@st/server-ui').User} User
 * @typedef {import('@st/server-ui').ViewContext} ViewContext
 * @typedef {import('@st/recent-history/protocol').Place} Place
 * @typedef {import('@st/protocol/text').Data} Data
 */

/** @param {User} user */
const storeOf = user => userStore(/** @type {any} */ (user.directories), user.handle);

/** @param {ViewContext} context */
const actorOf = context => ({ user: context.user.handle, session: context.session });

/** @param {{ ok: boolean, reason?: string }} done */
const refusal = done => (done.ok ? null : refusedFor(done.reason).refused);

/**
 * @param {import('./chat-engine.js').HistoryMessage} m
 * @returns {import('@st/recent-history/protocol').Message}
 */
const historyMessageOf = m => ({
    nodeId: m.node_id,
    text: /** @type {Data} */ (m.mes),
    name: /** @type {Data} */ (m.name),
    role: m.is_system ? 'system' : m.is_user ? 'user' : 'assistant',
    date: typeof m.send_date === 'string' || typeof m.send_date === 'number' ? m.send_date : null,
});

/**
 * @param {import('./chat-engine.js').ChatEngine} chats
 * @param {bigint[]} messages
 * @returns {Promise<(Data | null)[]>} the first bookmark's name at each
 */
async function labelsOf(chats, messages) {
    const marks = await chats.bookmarkAt(messages);
    const ids = marks.filter(mark => mark !== null);
    /** @type {({ id: bigint, name: Data | null } | null)[]} */
    const bookmarks = ids.length ? await chats.store.chatQuery('bookmarks', { ids }) : [];
    const names = new Map(bookmarks.flatMap(b => (b ? [[b.id, b.name]] : [])));
    return marks.map(mark => (mark === null ? null : names.get(mark) ?? null));
}

/**
 * @param {Awaited<ReturnType<typeof storeOf>>} store
 * @param {{ tree: bigint, at: bigint }[]} places messages of the store
 */
async function shownAt({ lib, chats }, places) {
    const [shown, labels] = await Promise.all([chatsShown(lib, places), labelsOf(chats, places.map(place => place.at))]);
    return places.map((_, i) => ({ chat: shown[i], label: labels[i] }));
}

/**
 * @param {Awaited<ReturnType<typeof storeOf>>} store
 * @param {Place} place
 * @returns {Promise<{ tree: bigint, message: bigint } | { refused: string }>}
 */
async function placeNamed({ lib, chats }, { history, at }) {
    const tree = await historyNamed(lib, history);
    if (tree === null) return { refused: NO_CHAT };
    const message = await chats.messageOf(tree, at);
    return message ? { tree, message: message.id } : { refused: NO_MESSAGE };
}

/** @type {import('@st/recent-history/server').Ports} */
export const recentHistoryPorts = {
    async entries(context, of, before, limit) {
        if (of === 'chat' && !context.chat) return null;
        const store = await storeOf(context.user);
        const page = await store.chats.recentHistory({ tree: of === 'chat' && context.chat ? BigInt(context.chat.tree) : null, before, limit });
        const ids = /** @type {bigint[]} */ (await store.chats.messageIds(page.entries.map(e => e.message.node_id)));
        const shown = await shownAt(store, page.entries.map((e, i) => ({ tree: e.tree, at: ids[i] })));
        return {
            entries: page.entries.map((e, i) => ({
                id: e.group ?? `at:${e.message.node_id}`,
                group: e.group,
                ...shown[i],
                message: historyMessageOf(e.message),
                split: e.split === null ? null : e.split.number === null ? { start: true } : { number: e.split.number },
                leaves: e.leaves,
            })),
            next: page.next,
        };
    },
    async leaves(context, group, before, limit) {
        const store = await storeOf(context.user);
        const page = await store.chats.historyLeaves({ group, before, limit });
        return { leaves: page.leaves.map(historyMessageOf), next: page.next };
    },
    async pinned(context) {
        const store = await storeOf(context.user);
        const { lib, chats } = store;
        const ids = (await chats.messageIds((await pins(lib)).map(p => p.nodeId))).filter(id => id !== null);
        const stored = await chats.stored(ids);
        /** @type {bigint[]} */
        const trees = [...new Set([...stored.values()].map(m => m.owner))];
        const histories = trees.length ? await lib.entities(trees, { fields: [], lists: [] }) : [];
        const here = new Set(trees.filter((_, i) => histories[i] && (histories[i].damaged || !histories[i].binned)));
        const places = ids.flatMap(at => {
            const tree = stored.get(at)?.owner;
            return here.has(tree) ? [{ tree, at }] : [];
        });
        const [messages, shown] = await Promise.all([chats.historyMessages(places.map(place => place.at)), shownAt(store, places)]);
        return places.flatMap(({ at }, i) => {
            const message = messages.get(at);
            return message ? [{ ...shown[i], message: historyMessageOf(message) }] : [];
        });
    },
    async pin(context, place, pinned) {
        const store = await storeOf(context.user);
        if (!pinned) {
            await unpin(store.lib, place.at);
            return null;
        }
        const found = await placeNamed(store, place);
        if ('refused' in found) return found.refused;
        await pin(store.lib, place.at);
        return null;
    },
    async rename(context, place, name) {
        const store = await storeOf(context.user);
        const found = await placeNamed(store, place);
        if ('refused' in found) return found.refused;
        const { tree, message } = found;
        const [bookmark] = await store.chats.bookmarkAt([message]);
        return refusal(bookmark === null
            ? await store.chats.createBookmark({ tree, node_id: place.at, name, actor: actorOf(context) })
            : await store.chats.changeBookmark({ tree, bookmark: String(bookmark), change: { name } }));
    },
    async deleteLine(context, place) {
        const store = await storeOf(context.user);
        const found = await placeNamed(store, place);
        if ('refused' in found) return found.refused;
        return refusal(await store.chats.deleteLine({ tree: found.tree, node_id: place.at, actor: actorOf(context) }));
    },
    async find(user, query, limit) {
        const { lib } = await storeOf(user);
        const search = query.trim();
        const found = await lib.query({
            within: { characters: true, personas: true },
            ...(search === '' ? { sortField: 'name', sortOrder: 'asc' } : { search, sortField: 'search', tieSortField: 'name', tieSortOrder: 'asc' }),
            includeTotal: false,
            limit,
        });
        if (found === 'invalid-cursor') return [];
        return (found.rows ?? []).map((/** @type {any} */ { id, item }) => ({ id, name: item?.name ?? '' }));
    },
};
