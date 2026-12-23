/**
 * The named bookmark a message is shown with: the newest at it, as `ChatEngine.sent` picks its `bookmark_link`.
 * @param {import('./chat-engine.js').ChatEngine} chats
 * @param {bigint} tree
 * @param {string} nodeId
 * @returns {Promise<{ id: string, name: string } | null>}
 */
export async function shownBookmark(chats, tree, nodeId) {
    const at = await chats.messageOf(tree, nodeId);
    if (!at) return null;
    const ids = await chats.store.chatQuery('bookmarksAt', { message: at.id });
    const bookmarks = ids.length ? await chats.store.chatQuery('bookmarks', { ids }) : [];
    const named = bookmarks.filter((/** @type {any} */ b) => b?.name);
    const shown = named[named.length - 1];
    return shown ? { id: String(shown.id), name: shown.name } : null;
}

/**
 * Names a chat list row: renames `bookmark`, else the bookmark at `nodeId`, else creates one there.
 * @param {import('./chat-engine.js').ChatEngine} chats
 * @param {object} p
 * @param {bigint} p.tree
 * @param {string} p.nodeId '' when `bookmark` is given
 * @param {string} p.bookmark '' to use the bookmark at `nodeId`, if any
 * @param {string} p.name
 * @param {import('./chat-engine.js').Actor} p.actor
 * @returns {Promise<{ ok: true, bookmark?: bigint } | { ok: false, reason: string }>}
 */
export async function nameRow(chats, { tree, nodeId, bookmark, name, actor }) {
    const at = bookmark ? null : await chats.messageOf(tree, nodeId);
    if (!bookmark && !at) return { ok: false, reason: 'unknown node' };
    const [there] = at ? await chats.bookmarkAt([at.id]) : [null];
    return bookmark || there !== null
        ? chats.changeBookmark({ tree, bookmark: bookmark || String(there), change: { name } })
        : chats.createBookmark({ tree, node_id: nodeId, name, actor });
}
