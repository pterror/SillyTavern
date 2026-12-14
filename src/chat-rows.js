/**
 * Names a row of the chat list: renames the bookmark `bookmark`, or the one at the message, or bookmarks the message.
 * @param {import('./chat-engine.js').ChatEngine} chats
 * @param {object} p
 * @param {bigint} p.tree
 * @param {string} p.nodeId the message; '' with `bookmark`
 * @param {string} p.bookmark '' for the one at the message, if any
 * @param {string} p.name
 * @param {import('./chat-engine.js').Actor} p.actor who bookmarks the message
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
