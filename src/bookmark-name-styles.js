import { TYPE } from './library-codes.js';

// Bookmarks are chat positions, not library entities, so their name style is stored as its own entity type.
export const BOOKMARK_NAME_STYLE = 'bookmark:';

/**
 * Delete records for the name styles of `bookmarks`, to commit with the bookmark deletes.
 * @param {any} store
 * @param {(string | bigint)[]} bookmarks
 */
export async function bookmarkNameStyleDeletes(store, bookmarks) {
    if (bookmarks.length === 0) return [];
    const ids = await store.libraryIds(bookmarks.map(b => [TYPE.nameStyle, `${BOOKMARK_NAME_STYLE}${b}`]));
    return ids.filter(id => id !== null).map(entity => ({ kind: 'entityDelete', entity }));
}
