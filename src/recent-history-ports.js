import { NO_HISTORY, NO_MESSAGE } from './chat-refusals.js';
import { chatsShown, historyNamed, peopleShown } from './chats-shown.js';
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
    // What the list is ordered by.
    date: time,
});

/**
 * A page of what a search finds, which can have rows an earlier page had.
 * @param {import('./chat-engine.js').ChatEngine} chats
 * @param {{ tree: bigint, through?: bigint } | null} line null: in every history
 * @param {{ search: string, character: string | null }} asked
 * @param {string | null} before previous page's `next`
 * @param {number} limit
 * @returns {Promise<{ rows: ListRow[], next: string | null }>}
 */
async function found(chats, line, { search, character }, before, limit) {
    /** @type {Map<string, ListRow>} */
    const rows = new Map();
    do {
        if (line === null) {
            const page = await chats.searchAll({
                search,
                ...(character === null ? {} : { character: BigInt(character) }),
                ...(before === null ? {} : { after: before }),
                limit,
            });
            for (const row of page.rows) rows.set(row.position, row);
            before = page.next;
        } else {
            // First what the index finds, then text the index can't tell of, back from the latest.
            const isScan = before?.startsWith('m');
            const page = await chats.searchEnds({
                ...line,
                search,
                ...(before === null ? {} : isScan ? { scanCursor: before } : { after: before }),
                limit,
            });
            for (const row of page.rows) rows.set(row.position, row);
            before = (page.more && !isScan ? page.next : page.scanCursor) ?? null;
        }
    } while (before !== null && rows.size < limit);
    return { rows: [...rows.values()], next: before };
}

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
    async entries(context, asked, before, limit) {
        const { of, search, character } = asked;
        const store = await storeOf(context.user);
        const { chats } = store;
        const here = context.chat && (await pointOfSession(chats, context.actsFor));
        if (of === 'line' && !here) return null;
        const line = of !== 'line' || !here ? null : {
            tree: here.tree,
            ...(here.at === null ? {} : { through: await chats.lineFirst(here.tree, here.at) }),
        };
        const isSearch = search !== '';
        const { rows, next } = isSearch
            ? await found(chats, line, asked, before, limit)
            : await chats.ends({ of: line ?? (character === null ? {} : { character: BigInt(character) }), before, limit });
        const [states, [at]] = await Promise.all([
            statesShown(store, rows),
            here?.at == null ? [null] : chats.externalIds([here.at]),
        ]);
        return {
            entries: rows.map(({ tree, group, position, split, others }, i) => ({
                id: isSearch ? position : group,
                ...states[i],
                current: here?.tree === tree && states[i].message.nodeId === at,
                ...(isSearch || split === null
                    ? { split: null, others: 0 }
                    : { split: split.number === null ? { start: true } : { number: split.number }, others }),
            })),
            next,
        };
    },
    async ends(context, entry, character, before, limit) {
        const store = await storeOf(context.user);
        const { rows, next } = await store.chats.endGroup({
            group: entry,
            ...(character === null ? {} : { character: BigInt(character) }),
            before,
            limit,
        });
        return { states: await statesShown(store, rows), next };
    },
    async character(user, id) {
        const { lib } = await storeOf(user);
        const person = (await peopleShown(lib, [BigInt(id)])).get(BigInt(id));
        return person === undefined ? null : { id, name: person.name };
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
    async recent(user, also, limit) {
        const { lib } = await storeOf(user);
        const found = await lib.query({ sortField: 'date_last_chat', sortOrder: 'desc', includeTotal: false, limit });
        const rows = found === 'invalid-cursor' ? [] : found.rows ?? [];
        const ids = rows.flatMap(({ id, date_last_chat: last }) => (last > 0 ? [BigInt(id)] : []));
        if (also !== null && !ids.includes(BigInt(also))) ids.push(BigInt(also));
        const people = await peopleShown(lib, ids);
        return ids.flatMap(id => {
            const person = people.get(id);
            return person === undefined ? [] : [{ id: String(id), name: person.name, picture: { images: [person.picture], collage: false } }];
        });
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
