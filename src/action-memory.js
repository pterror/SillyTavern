import { AsyncLocalStorage } from 'node:async_hooks';

/**
 * Remembers in a user's store which actions were done, so that one a page sends again after a restart isn't done twice.
 * An action's id goes into the action's own first commit: either both are saved or neither.
 * @typedef {import('@st/protocol').HttpAnswer} Answer
 * @typedef {import('@st/server-ui').Saves} Saves
 * @typedef {{ at: number, answer: Answer | null }} Stored `at`: when it was done, epoch ms
 * @typedef {{ kind: string, [key: string]: unknown }} StoreRecord
 */

/** Meta key of the ids that may have an entry of their own; a store can't list its meta keys. */
const INDEX_KEY = 'actions';
/** @param {string} id */
const keyOf = id => `action:${id}`;

/** How long an action whose answer no page confirmed is remembered. */
export const KEPT_MS = 7 * 24 * 60 * 60 * 1000;
/** An answer is stored if the page hasn't confirmed it by then, so that a confirmed one costs no save. */
const UNCONFIRMED_AFTER_MS = 2000;

/**
 * The action the running code belongs to. `mark`: whether its id is stored; `done`: it returned, and what still saves
 * for it is work it left in the background.
 * @typedef {{ id: string, memory: ActionMemory, mark: 'missing' | 'storing' | 'stored', saves: number, done: boolean }} Running
 */
/** @type {AsyncLocalStorage<Running>} */
const running = new AsyncLocalStorage();

/** @type {WeakMap<object, ActionMemory>} by store */
const memories = new WeakMap();

class ActionMemory {
    /** @type {Map<string, Stored & { timer: ReturnType<typeof setTimeout> | null }>} */
    #known = new Map();
    /** @type {Set<string>} ids whose entries the next commit deletes */
    #forgotten = new Set();
    #commit;

    /** @param {{ commit(records: object[]): Promise<unknown> }} store */
    constructor(store) {
        this.#commit = store.commit.bind(store);
    }

    /** @param {{ meta(keys: string[]): Promise<(string | null)[]> }} store */
    async load(store) {
        const [index] = await store.meta([INDEX_KEY]);
        /** @type {string[]} */
        const ids = index === null ? [] : JSON.parse(index);
        if (ids.length === 0) return;
        const values = await store.meta(ids.map(keyOf));
        for (const [i, id] of ids.entries()) {
            const json = values[i];
            if (json === null) continue;
            const { at, answer = null } = JSON.parse(json);
            if (at < Date.now() - KEPT_MS) this.#forgotten.add(id);
            else this.#known.set(id, { at, answer, timer: null });
        }
    }

    /**
     * Commits `records` with the entry of the running action if it has none yet, and with the deletions that wait.
     * @template T
     * @param {Running | null} action
     * @param {StoreRecord[]} records
     * @param {(records: StoreRecord[]) => Promise<T>} commit
     * @returns {Promise<T>}
     */
    async commitWith(action, records, commit) {
        if (!action || action.done || action.mark !== 'missing') return commit(records);
        const { id } = action;
        action.mark = 'storing';
        const at = Date.now();
        // In the order they were done.
        for (const [old, { at: doneAt }] of this.#known) {
            if (doneAt >= at - KEPT_MS) break;
            this.forget(old);
        }
        this.#known.set(id, { at, answer: null, timer: null });
        const forgotten = [...this.#forgotten];
        try {
            const done = await commit([
                ...records,
                { kind: 'metaValue', key: keyOf(id), json: JSON.stringify({ at }) },
                { kind: 'metaValue', key: INDEX_KEY, json: JSON.stringify([...this.#known.keys()]) },
                ...forgotten.map(each => ({ kind: 'metaValue', key: keyOf(each) })),
            ]);
            action.mark = 'stored';
            for (const each of forgotten) this.#forgotten.delete(each);
            return done;
        } catch (error) {
            action.mark = 'missing';
            this.#known.delete(id);
            throw error;
        }
    }

    /** @param {Running} action */
    async markNow(action) {
        await this.commitWith(action, [], this.#commit);
    }

    /**
     * @param {string} id
     * @returns {{ answer: Answer | null } | null}
     */
    find(id) {
        const found = this.#known.get(id);
        return found ? { answer: found.answer } : null;
    }

    /**
     * @param {string} id
     * @param {Answer} answer
     * @param {boolean} soon
     */
    answered(id, answer, soon) {
        const found = this.#known.get(id);
        if (!found) return;
        found.answer = answer;
        const store = () => void this.#store(id).catch(error => console.error('[actions] cannot store an answer:', error));
        if (soon) store();
        else found.timer = setTimeout(store, UNCONFIRMED_AFTER_MS);
    }

    /** @param {string} id */
    async #store(id) {
        const found = this.#known.get(id);
        if (!found) return;
        if (found.timer) clearTimeout(found.timer);
        found.timer = null;
        const { at, answer } = found;
        await this.#commit([{ kind: 'metaValue', key: keyOf(id), json: JSON.stringify({ at, answer }) }]);
    }

    /** @param {string} id */
    forget(id) {
        const found = this.#known.get(id);
        if (!found) return;
        if (found.timer) clearTimeout(found.timer);
        this.#known.delete(id);
        this.#forgotten.add(id);
    }

    /** Stores the answers that still wait for their page. */
    async flush() {
        await Promise.all([...this.#known].filter(([, { timer }]) => timer !== null).map(([id]) => this.#store(id)));
    }
}

/**
 * Starts remembering the actions of `store`: its `commit` stores the id of the action it runs for.
 * @param {any} store
 */
export async function rememberActions(store) {
    const memory = new ActionMemory(store);
    await memory.load(store);
    memories.set(store, memory);
    const commit = store.commit;
    store.commit = (/** @type {StoreRecord[]} */ records) => committing(store, records, commit);
}

/**
 * Runs `commit` as the running action's, once for each save the action makes. For a queue that commits for several
 * callers at once, with `commit` adding to the queue: the queue's own commits go through `outsideActions`.
 * @template T
 * @param {object} store
 * @param {StoreRecord[]} records
 * @param {(records: StoreRecord[]) => Promise<T>} commit
 * @returns {Promise<T>}
 */
export function committing(store, records, commit) {
    const action = running.getStore() ?? null;
    if (!action || action.memory !== memories.get(store)) return commit(records);
    action.saves++;
    return outsideActions(() => action.memory.commitWith(action, records, commit));
}

/**
 * @template T
 * @param {() => T} fn
 * @returns {T}
 */
export function outsideActions(fn) {
    return running.exit(fn);
}

/** @type {((type: string, saves: number) => void) | null} */
let onSaves = null;

/**
 * @param {(type: string, saves: number) => void} listener called after each action with how many saves it made
 */
export function watchSaves(listener) {
    onSaves = listener;
}

/**
 * @param {any} store
 * @returns {ActionMemory}
 */
export function actionsOf(store) {
    const memory = memories.get(store);
    if (!memory) throw new Error('rememberActions was not called for this store');
    return memory;
}

/**
 * @template T
 * @param {any} store
 * @param {{ id: string, type: string, saves: Saves | null }} action
 * @param {() => Promise<T>} act
 * @returns {Promise<T>}
 */
export async function duringAction(store, { id, type, saves }, act) {
    /** @type {Running} */
    const action = { id, memory: actionsOf(store), mark: 'missing', saves: 0, done: false };
    if (saves === 'files') await action.memory.markNow(action);
    try {
        return await running.run(action, act);
    } finally {
        action.done = true;
        onSaves?.(type, action.saves);
        if (action.saves > 1 && saves === null) console.warn(`[actions] ${type} made ${action.saves} saves, but its feature doesn't say so in \`saves\``);
    }
}
