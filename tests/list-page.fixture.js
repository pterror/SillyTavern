/* global BigInt */

/**
 * A page of characters, and of histories where `lists` says so, as `LibraryEngine.query` answers.
 * @param {import('../src/library-engine.js').LibraryEngine} lib
 * @param {object} [o]
 * @param {{ lists?: string[], tags?: any, fav?: boolean, world?: string, ranges?: any, ids?: string[], excludeIds?: string[], search?: string }} [o.filter]
 * @param {{ field?: string, order?: 'asc' | 'desc', seed?: number }} [o.sort]
 * @param {number} [o.page] from 1; not counted when `cursor` is given
 * @param {number} [o.pageSize]
 * @param {string} [o.cursor]
 * @returns {Promise<any>} or 'invalid-cursor'
 */
export function listPage(lib, { filter = {}, sort = {}, page = 1, pageSize = 100, cursor } = {}) {
    const { lists = ['characters'], world, ids, excludeIds, ...rest } = filter;
    return lib.query({
        ...rest,
        within: Object.fromEntries(lists.map(list => [list, true])),
        ...(world === undefined ? {} : { world: BigInt(world) }),
        ...(ids === undefined ? {} : { ids: ids.map(BigInt) }),
        ...(excludeIds === undefined ? {} : { excludeIds: excludeIds.map(BigInt) }),
        sortField: sort.field,
        sortOrder: sort.order,
        seed: sort.seed,
        offset: cursor === undefined ? (page - 1) * pageSize : 0,
        limit: pageSize,
        cursor,
    });
}
