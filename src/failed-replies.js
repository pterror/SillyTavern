import { randomUUID } from 'node:crypto';

/**
 * Requests to a model's server that gave no reply, kept with the message they were for until the user deletes them. In
 * the store's meta values: per history a list of them (`Failed`), and each answer by itself.
 * @typedef {import('./user-stores.js').UserStore} UserStore
 * @typedef {import('./held.js').Point} Point
 * @typedef {{ id: string, at: string | null, time: number, service: string, model: string | null, status: number | null, why: import('./model-answer.js').Why }} Failed
 *   `at`: the message's number; null for the start. `time`: epoch ms
 */

/** @param {bigint} tree */
const listKey = tree => `failed_replies:${tree}`;
/** @param {string} id */
const answerKey = id => `failed_reply:${id}`;
/** @param {bigint} tree */
const laneOf = tree => `failed:${tree}`;

/**
 * @param {import('./library-engine.js').LibraryEngine} lib
 * @param {bigint} tree
 * @returns {Promise<Failed[]>}
 */
async function failedIn(lib, tree) {
    const [json] = await lib.store.meta([listKey(tree)]);
    return typeof json === 'string' ? JSON.parse(json) : [];
}

/**
 * @param {bigint} tree
 * @param {Failed[]} list
 * @param {(failed: Failed) => boolean} isGone
 * @returns {object[]} no records if none is
 */
function recordsWithout(tree, list, isGone) {
    const gone = list.filter(isGone);
    if (gone.length === 0) return [];
    const kept = list.filter(failed => !gone.includes(failed));
    return [
        { kind: 'metaValue', key: listKey(tree), ...(kept.length === 0 ? {} : { json: JSON.stringify(kept) }) },
        ...gone.map(({ id }) => ({ kind: 'metaValue', key: answerKey(id) })),
    ];
}

/**
 * @param {UserStore} store
 * @param {bigint} tree
 * @param {string | null} message null: the start
 * @param {Omit<Failed, 'id' | 'at' | 'time'>} failed
 * @param {string} answer
 */
export async function keepFailed({ lib, chats }, tree, message, failed, answer) {
    const [at] = message === null ? [null] : await chats.messageIds([message]);
    if (message !== null && at === null) throw new Error('the message is gone');
    const id = randomUUID();
    await chats.serialized(laneOf(tree), async () => {
        const list = [...await failedIn(lib, tree), { id, at: at === null ? null : String(at), time: Date.now(), ...failed }];
        await lib.store.commit([
            { kind: 'metaValue', key: listKey(tree), json: JSON.stringify(list) },
            { kind: 'metaValue', key: answerKey(id), json: JSON.stringify(answer) },
        ]);
    });
}

/**
 * @param {UserStore} store
 * @param {Point} point
 * @returns {Promise<(Omit<Failed, 'at'> & { message: string | null })[]>} those of the line that ends there, oldest first
 */
export async function failedOn({ lib, chats }, { tree, at: end }) {
    const list = await failedIn(lib, tree);
    const ats = end === null ? [] : [...new Set(list.flatMap(({ at }) => at ?? []))];
    const isOn = await Promise.all(ats.map(at => BigInt(at) === end || lib.store.chatQuery('within', { message: BigInt(at), at: end })));
    const on = ats.filter((_, i) => isOn[i]);
    const names = new Map((await chats.externalIds(on.map(BigInt))).map((name, i) => [on[i], name]));
    return list.flatMap(({ at, ...failed }) => {
        const message = at === null ? null : names.get(at);
        return message === undefined ? [] : [{ ...failed, message }];
    });
}

/**
 * @param {UserStore} store
 * @param {bigint} tree
 * @param {string} id
 * @returns {Promise<string | null>} null if it was deleted
 */
export async function answerOfFailed({ lib }, tree, id) {
    if (!(await failedIn(lib, tree)).some(failed => failed.id === id)) return null;
    const [json] = await lib.store.meta([answerKey(id)]);
    return typeof json === 'string' ? JSON.parse(json) : null;
}

/**
 * @param {UserStore} store
 * @param {bigint} tree
 * @param {readonly string[]} ids
 */
export async function deleteFailed({ lib, chats }, tree, ids) {
    await chats.serialized(laneOf(tree), async () => {
        const records = recordsWithout(tree, await failedIn(lib, tree), ({ id }) => ids.includes(id));
        if (records.length > 0) await lib.store.commit(records);
    });
}

/**
 * @param {UserStore} store
 * @param {{ histories: bigint[], messages: bigint[] }} erased `messages`: first ones of lines
 * @returns {Promise<object[]>} records to commit with those that erase these
 */
export async function failedErasedWith({ lib }, { histories, messages }) {
    /** @type {any[]} */
    const lines = messages.length === 0 ? [] : await lib.store.chatQuery('messages', { ids: messages, binned: true });
    const records = [];
    for (const tree of new Set([...histories, ...lines.flatMap(line => line?.owner ?? [])])) {
        const list = await failedIn(lib, tree);
        const isErased = await Promise.all(list.map(async ({ at }) => {
            if (at === null || histories.includes(tree)) return histories.includes(tree);
            const under = await Promise.all(messages.map(message => message === BigInt(at) || lib.store.chatQuery('within', { message, at: BigInt(at) })));
            return under.includes(true);
        }));
        records.push(...recordsWithout(tree, list, failed => isErased[list.indexOf(failed)]));
    }
    return records;
}
