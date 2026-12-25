/**
 * What a point in a history holds, by key: what the server writes there and how it reads it. The engine reads two of these
 * itself: `present:<character id>`, and a value that links a lorebook, under any key.
 */
import { canonicalStringify } from '../public/scripts/hash-utils.js';

export const PRESENT = 'present:';
export const NOTE = 'note:';
export const LOREBOOK = 'lorebook:';
export const STATEMENT = 'stmt:';
export const FACT = 'fact:';
export const TIMED = 'timed:';
export const SCENARIO = 'scenario';

/** The note that lorebook entries placed before or after the author's note go around. */
export const AUTHORS_NOTE = 'author';

const LINK = '\u0001';

/**
 * A point in a history; `at` null is its start.
 * @typedef {{ tree: bigint, at: bigint | null }} Point
 * @typedef {{ field: string, json: string | null, change: bigint, message: bigint | null }} Stated `json` null: unset there
 */

/** @param {bigint | string} character */
export const presentKey = character => `${PRESENT}${character}`;

/**
 * Its text decides whether two starts are equal, so it is only ever written here.
 * @param {number} order
 * @param {boolean} [muted]
 */
export const presentJson = (order, muted = false) => (muted ? `{"order":${order},"muted":true}` : `{"order":${order}}`);

/**
 * The state of a start with these people, as `matchingStart` compares it.
 * @param {{ character: bigint | string, muted?: boolean }[]} people in order
 * @returns {{ key: string, value: string }[]}
 */
export const startOf = people => people.map(({ character, muted }, i) => ({ key: presentKey(character), value: presentJson(i, muted) }));

/** @param {bigint | string} book */
export const lorebookKey = book => `${LOREBOOK}${book}`;

/** @param {bigint | string} book */
export const lorebookValue = book => `${LINK}${book}`;

/**
 * @param {string | null | undefined} value
 * @returns {bigint | null}
 */
export function linkedLorebook(value) {
    const id = value?.startsWith(LINK) ? value.slice(1) : '';
    return /^\d+$/.test(id) ? BigInt(id) : null;
}

/**
 * @param {import('./settings-cascade.js').Statement} statement
 */
export function statementKey({ set, aspect }) {
    const one = /** @type {any} */ (set);
    const single = one !== null && typeof one === 'object' && one.key === 'name' && typeof one.equals === 'string' && Object.keys(one).length === 2;
    return `${STATEMENT}${aspect}:${single ? one.equals : canonicalStringify(set)}`;
}

/**
 * @param {bigint | string} about id of what the fact is about
 * @param {string} name
 */
export const factKey = (about, name) => `${FACT}${about}:${name}`;

/**
 * @param {string} effect
 * @param {bigint | string} entry id of the entry, not of its place in a lorebook
 */
export const timedKey = (effect, entry) => `${TIMED}${effect}:${entry}`;

const pointOf = (/** @type {Point} */ { tree, at }) => (at === null ? { tree } : { tree, at });

/**
 * What applies at a point under the keys that start with `prefix`, the nearest first. What is unset there is left out.
 * @param {any} store the engine's
 * @param {Point} point
 * @param {string} prefix
 * @returns {Promise<(Stated & { json: string })[]>}
 */
export async function heldUnder(store, point, prefix) {
    const stated = /** @type {Stated[]} */ (await store.chatQuery('stated', { ...pointOf(point), prefix }));
    return /** @type {(Stated & { json: string })[]} */ (stated.filter(each => each.json !== null));
}

/**
 * Settings statements that apply at a point, the nearest first: every one a point above makes, up to where its key is
 * unset.
 * @param {any} store the engine's
 * @param {Point} point
 * @returns {Promise<import('./settings-cascade.js').Statement[]>}
 */
export async function statementsHeld(store, point) {
    const stated = /** @type {Stated[]} */ (await store.chatQuery('stated', { ...pointOf(point), prefix: STATEMENT, every: true }));
    const cut = new Set();
    const seen = new Set();
    /** @type {import('./settings-cascade.js').Statement[]} */
    const statements = [];
    for (const { field, json, message } of stated) {
        // Only the last change a point makes to a key counts there.
        const here = `${message ?? ''} ${field}`;
        if (cut.has(field) || seen.has(here)) continue;
        seen.add(here);
        if (json === null) cut.add(field);
        else statements.push(JSON.parse(json));
    }
    return statements;
}
