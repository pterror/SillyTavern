import { NO_HISTORY, NO_MESSAGE } from './chat-refusals.js';
import { chatsShown, historyNamed } from './chats-shown.js';
import { pin, pins, startPin, startPinned, unpin } from './pins.js';
import { pointOfSession } from './settings-places.js';
import { userStore } from './user-stores.js';

/**
 * @typedef {import('@st/server-ui').User} User
 * @typedef {import('@st/recent-history/protocol').State} State
 * @typedef {import('./chat-engine.js').ListRow} ListRow
 * @typedef {import('./user-stores.js').UserStore} UserStore
 */

/** @param {User} user */
const storeOf = user => userStore(/** @type {any} */ (user.directories), user.handle);

/**
 * @param {import('./chat-engine.js').HistoryMessage | null} m null: a start
 * @param {number | null} time
 * @returns {import('@st/recent-history/protocol').Message}
 */
const messageShown = (m, time) => ({
    nodeId: m?.node_id ?? null,
    text: /** @type {any} */ (m?.mes ?? ''),
    name: /** @type {any} */ (m?.name ?? ''),
    role: m?.is_system ? 'system' : m?.is_user ? 'user' : 'assistant',
    date: typeof m?.send_date === 'string' || typeof m?.send_date === 'number' ? m.send_date : time,
});

/**
 * @param {UserStore} store
 * @param {Pick<ListRow, 'tree' | 'message' | 'time' | 'bookmarks'>[]} rows
 * @returns {Promise<State[]>}
 */
async function statesShown(store, rows) {
    const ids = await store.chats.messageIds(rows.map(({ message }) => message?.node_id ?? ''));
    const shown = await chatsShown(
        store,
        rows.map(({ tree }, i) => ({ tree, at: ids[i] })),
    );
    return rows.map(({ message, time, bookmarks }, i) => ({
        chat: shown[i],
        message: messageShown(message, time),
        bookmarks: /** @type {any} */ (bookmarks),
    }));
}

/** @type {import('@st/recent-history/server').Ports} */
export const recentHistoryPorts = {
    async entries(context, of, before, limit) {
        const store = await storeOf(context.user);
        const { chats } = store;
        const here = context.chat && (await pointOfSession(chats, context.actsFor));
        if (of === 'line' && !here) return null;
        const line = of !== 'line' || !here ? {} : {
            tree: here.tree,
            ...(here.at === null ? {} : { through: await chats.lineFirst(here.tree, here.at) }),
        };
        const { rows, next } = await chats.ends({ of: line, before, limit });
        const [states, [at]] = await Promise.all([
            statesShown(store, rows),
            here?.at == null ? [null] : chats.externalIds([here.at]),
        ]);
        return {
            entries: rows.map(({ tree, group, split, others }, i) => ({
                id: group,
                ...states[i],
                current: here?.tree === tree && states[i].message.nodeId === at,
                split: split === null ? null : split.number === null ? { start: true } : { number: split.number },
                others,
            })),
            next,
        };
    },
    async ends(context, entry, before, limit) {
        const store = await storeOf(context.user);
        const { rows, next } = await store.chats.endGroup({ group: entry, before, limit });
        return { states: await statesShown(store, rows), next };
    },
    async pinned(context) {
        const store = await storeOf(context.user);
        const { lib, chats } = store;
        const pinned = await pins(lib);
        const ids = await chats.messageIds(pinned.map(({ nodeId }) => nodeId));
        const stored = await chats.stored(ids.filter((id) => id !== null));
        const points = pinned.flatMap(({ nodeId }, i) => {
            const [id, start] = [ids[i], startPinned(nodeId)];
            const tree = start ?? (id === null ? undefined : stored.get(id)?.owner);
            return tree === undefined ? [] : [{ tree, at: start === null ? id : null }];
        });
        const trees = [...new Set(points.map(({ tree }) => tree))];
        const histories = trees.length ? await lib.entities(trees, { fields: [], lists: [] }) : [];
        const there = new Set(trees.filter((_, i) => histories[i] && (histories[i].damaged || !histories[i].binned)));
        return statesShown(store, await chats.rowsAt(points.filter(({ tree }) => there.has(tree))));
    },
    async pin(context, { history, at }, pinned) {
        const { lib, chats } = await storeOf(context.user);
        const key = at ?? startPin(history);
        if (!pinned) {
            await unpin(lib, key);
            return null;
        }
        const tree = await historyNamed(lib, history);
        if (tree === null) return NO_HISTORY;
        if (at !== null && !(await chats.messageOf(tree, at))) return NO_MESSAGE;
        await pin(lib, key);
        return null;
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
