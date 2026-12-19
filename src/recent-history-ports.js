import { userStore } from './user-stores.js';
import { nameRow } from './chat-rows.js';
import { ownerOfTree } from './tree-owner.js';
import { avatarsOf } from './owner-avatars.js';
import { pin, pins, unpin } from './pins.js';

/**
 * @typedef {import('@st/server-ui').User} User
 * @typedef {import('@st/server-ui').ViewContext} ViewContext
 * @typedef {import('@st/protocol').ChatOwner} ChatOwner
 */

/** @param {User} user */
const storeOf = user => userStore(/** @type {any} */ (user.directories), user.handle);

/** @param {ViewContext} context */
const actorOf = context => ({ user: context.user.handle, session: context.session });

/**
 * @param {import('./chat-engine.js').HistoryMessage} m
 * @returns {import('@st/recent-history/protocol').Message}
 */
const historyMessageOf = m => ({
    nodeId: m.node_id,
    text: m.mes,
    name: m.name,
    role: m.is_system ? 'system' : m.is_user ? 'user' : 'assistant',
    date: typeof m.send_date === 'string' || typeof m.send_date === 'number' ? m.send_date : null,
});

/**
 * First bookmark name per message, for messages that have one.
 * @param {import('./chat-engine.js').ChatEngine} chats
 * @param {string[]} nodeIds
 * @returns {Promise<Map<string, string>>}
 */
async function labelsOf(chats, nodeIds) {
    const ids = await chats.messageIds(nodeIds);
    const stored = nodeIds.flatMap((nodeId, i) => (ids[i] === null ? [] : [{ nodeId, id: /** @type {bigint} */ (ids[i]) }]));
    const marks = await chats.bookmarkAt(stored.map(m => m.id));
    const named = /** @type {bigint[]} */ (marks.filter(mark => mark !== null));
    const bookmarks = new Map((named.length ? await chats.store.chatQuery('bookmarks', { ids: named }) : []).filter(Boolean).map((/** @type {any} */ b) => [b.id, b.name]));
    /** @type {Map<string, string>} */
    const labels = new Map();
    stored.forEach(({ nodeId }, i) => {
        const name = marks[i] === null ? undefined : bookmarks.get(marks[i]);
        if (typeof name === 'string') labels.set(nodeId, name);
    });
    return labels;
}

/**
 * @param {Awaited<ReturnType<typeof storeOf>>} store
 * @param {ChatOwner} owner
 */
async function treeOf(store, owner) {
    const [tree] = await store.people.trees([owner]);
    return tree ?? null;
}

/** @type {import('@st/recent-history/server').Ports} */
export const recentHistoryPorts = {
    async entries(context, of, before, limit) {
        const store = await storeOf(context.user);
        let tree = null;
        if (of === 'chat') {
            if (!context.chat) return null;
            tree = BigInt(context.chat.tree);
        }
        const page = await store.chats.recentHistory({ tree, before, limit });
        const trees = [...new Set(page.entries.map(e => e.tree))];
        const names = await store.people.owners(trees);
        /** @type {Map<bigint, ChatOwner>} */
        const owners = new Map();
        for (const each of trees) {
            const owner = await ownerOfTree(store, each);
            if (owner) owners.set(each, owner);
        }
        const labels = await labelsOf(store.chats, page.entries.map(e => e.message.node_id));
        const shownTrees = trees.filter(t => owners.has(t));
        const avatars = new Map((await avatarsOf(store.lib, shownTrees.map(t => /** @type {ChatOwner} */ (owners.get(t))))).map((a, i) => [shownTrees[i], a]));
        /** @type {import('@st/recent-history/server').Listed[]} */
        const entries = [];
        for (const e of page.entries) {
            const owner = owners.get(e.tree);
            if (!owner) continue;
            entries.push({
                id: e.group ?? `at:${e.message.node_id}`,
                group: e.group,
                chat: { owner, name: names.get(e.tree)?.name ?? '', avatar: /** @type {import('@st/protocol').Avatar} */ (avatars.get(e.tree)) },
                message: historyMessageOf(e.message),
                label: labels.get(e.message.node_id) ?? null,
                split: e.split === null ? null : e.split.number === null ? { start: true } : { number: e.split.number },
                leaves: e.leaves,
            });
        }
        return { entries, next: page.next };
    },
    async leaves(context, group, before, limit) {
        const store = await storeOf(context.user);
        const page = await store.chats.historyLeaves({ group, before, limit });
        return { leaves: page.leaves.map(historyMessageOf), next: page.next };
    },
    async pinned(context) {
        const store = await storeOf(context.user);
        const all = await pins(store.lib);
        const ids = await store.chats.messageIds(all.map(p => p.nodeId));
        const stored = await store.chats.stored(/** @type {bigint[]} */ (ids.filter(id => id !== null)));
        const messages = await store.chats.historyMessages([...stored.keys()]);
        const labels = await labelsOf(store.chats, all.map(p => p.nodeId));
        /** @type {import('@st/recent-history/protocol').Pinned[]} */
        const pinned = [];
        for (const [i, p] of all.entries()) {
            const id = ids[i];
            const message = id === null ? undefined : messages.get(id);
            const tree = await treeOf(store, p.owner);
            if (!message || tree === null || stored.get(/** @type {bigint} */ (id))?.owner !== tree) continue;
            const name = (await store.people.owners([tree])).get(tree)?.name ?? '';
            const [avatar] = await avatarsOf(store.lib, [p.owner]);
            pinned.push({ chat: { owner: p.owner, name, avatar }, message: historyMessageOf(message), label: labels.get(p.nodeId) ?? null });
        }
        return pinned;
    },
    async pin(context, chat, nodeId, pinned) {
        const { lib } = await storeOf(context.user);
        if (pinned) await pin(lib, nodeId, chat);
        else await unpin(lib, nodeId);
    },
    async rename(context, chat, nodeId, name) {
        const store = await storeOf(context.user);
        const tree = await treeOf(store, chat);
        if (tree === null) return 'There is no such chat.';
        const named = await nameRow(store.chats, { tree, nodeId, bookmark: '', name, actor: actorOf(context) });
        return named.ok ? null : named.reason;
    },
    async deleteLine(context, chat, nodeId) {
        const store = await storeOf(context.user);
        const tree = await treeOf(store, chat);
        if (tree === null) return 'There is no such chat.';
        const deleted = await store.chats.deleteLine({ tree, node_id: nodeId, actor: actorOf(context), confirm: 'any' });
        return deleted.ok ? null : deleted.reason ?? 'The line could not be deleted.';
    },
    async find(user, kind, query, limit) {
        const { lib } = await storeOf(user);
        const search = query.trim();
        const found = await lib.query({
            ...(search === '' ? { sortField: 'name', sortOrder: 'asc' } : { search, sortField: 'search', tieSortField: 'name', tieSortOrder: 'asc' }),
            groupsOnly: kind === 'group',
            includeGroups: kind === 'group',
            includeTotal: false,
            limit,
        });
        if (found === 'invalid-cursor') return [];
        return (found.rows ?? []).map((/** @type {any} */ row) => ({
            owner: row.type === 'group' ? { group: row.id } : { avatar: row.id },
            name: typeof row.item?.name === 'string' ? row.item.name : row.id,
        }));
    },
};
