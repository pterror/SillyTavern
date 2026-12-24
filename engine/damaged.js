/**
 * A batch read gives an item with damaged records as `{ id, damaged }`; a message also has its place in the tree
 * (`owner`, null if unknown, `parent` and `replies`). Using anything else of it throws a `DamagedItem`, so a caller
 * that doesn't look at `damaged` can't take the missing values for empty ones and save them.
 */

/**
 * @typedef {'entity' | 'message' | 'session'} DamagedKind which ids `id` is one of
 * @typedef {{ id: bigint, damaged: { file: string, offset: number }, owner?: bigint | null, parent?: bigint | null, replies?: number }} Damaged
 */

export class DamagedItem extends Error {
    /**
     * @param {Damaged} item
     * @param {DamagedKind} kind
     */
    constructor({ id, damaged: { file, offset } }, kind) {
        super(`Item ${id} can't be read: record log file ${file} is damaged at byte ${offset}.`);
        this.name = 'DamagedItem';
        this.id = id;
        this.kind = kind;
        this.file = file;
        this.offset = offset;
    }
}

/**
 * @param {Damaged} item
 * @param {DamagedKind} kind
 */
function guarded(item, kind) {
    const fail = () => {
        throw new DamagedItem(item, kind);
    };
    return new Proxy(item, {
        // `await` and `Promise.resolve` look for `then` on whatever they are given.
        get: (target, name) => Object.hasOwn(target, name) ? /** @type {any} */ (target)[name] : name === 'then' ? undefined : fail(),
        ownKeys: fail,
        set: fail,
    });
}

/**
 * Guards the damaged items of a batch read's result: a list of items, or a book with its `entries`.
 * @template T
 * @param {T} result
 * @param {DamagedKind} kind
 * @returns {T}
 */
export function guardDamaged(result, kind) {
    const r = /** @type {any} */ (result);
    if (Array.isArray(r)) {
        for (let i = 0; i < r.length; i++) if (r[i]?.damaged) r[i] = guarded(r[i], kind);
    } else if (Array.isArray(r?.entries)) {
        for (const e of r.entries) if (e.entity?.damaged) e.entity = guarded(e.entity, kind);
        guardDamaged(r.original, kind);
    }
    return result;
}
