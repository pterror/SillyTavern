import { TYPE } from './library-codes.js';

/**
 * @param {import('./user-stores.js').UserStore} store
 * @param {bigint} tree
 * @returns {Promise<import('@st/protocol').ChatOwner | null>} the tree's character or group
 */
export async function ownerOfTree(store, tree) {
    const [key] = await store.lib.store.libraryKeys([tree]);
    if (!key) return null;
    return key.type === TYPE.group ? { group: key.key } : { avatar: key.key };
}
