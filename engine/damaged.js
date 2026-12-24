/**
 * A batch read gives an item with damaged records as `{ id, damaged }`. Using anything else of it throws, so a caller
 * that doesn't look at `damaged` can't take the missing values for empty ones and save them.
 */

/** @typedef {{ id: bigint, damaged: { file: string, offset: number } }} Damaged */

/**
 * @param {Damaged} item
 */
function guarded(item) {
    const fail = () => {
        const { file, offset } = item.damaged;
        throw new Error(`Item ${item.id} can't be read: record log file ${file} is damaged at byte ${offset}.`);
    };
    return new Proxy(item, {
        // `await` and `Promise.resolve` look for `then` on whatever they are given.
        get: (target, name) => name === 'id' || name === 'damaged' ? target[name] : name === 'then' ? undefined : fail(),
        ownKeys: fail,
        set: fail,
    });
}

/**
 * Guards the damaged items of a batch read's result: a list of items, or a book with its `entries`.
 * @template T
 * @param {T} result
 * @returns {T}
 */
export function guardDamaged(result) {
    const r = /** @type {any} */ (result);
    if (Array.isArray(r)) {
        for (let i = 0; i < r.length; i++) if (r[i]?.damaged) r[i] = guarded(r[i]);
    } else if (Array.isArray(r?.entries)) {
        for (const e of r.entries) if (e.entity?.damaged) e.entity = guarded(e.entity);
        guardDamaged(r.original);
    }
    return result;
}
