/**
 * Changes a page asks for to who is present at a point and what else it holds.
 */
import { NO_CHARACTER, NO_MESSAGE, refusedFor } from './chat-refusals.js';
import { pointNamed } from './chats-reads.js';
import { LOREBOOK, PRESENT, lorebookKey, lorebookValue, presentJson, presentKey } from './held.js';
import { TYPE } from './library-codes.js';
import { areCharacters } from './messages-as.js';
import { changeState } from './state-changes.js';
import { userStore } from './user-stores.js';

/**
 * @typedef {import('@st/server-ui').ViewContext} ViewContext
 * @typedef {import('./chat-request.js').ChatContext} ChatContext
 * @typedef {import('@st/chats/server').Written} Written
 * @typedef {{ character: bigint, muted: boolean, order?: number }} Person `order`: the number they have now, not their place
 */

/** What marks a stored link; see `linkedLorebook`. */
const LINK_MARK = '\u0001';
const PRESENCE_REFUSED = Object.freeze({ refused: 'Who is present is changed by joining and leaving.' });

/**
 * What a page asks a point to hold, as it is stored.
 * @param {import('./library-engine.js').LibraryEngine} lib
 * @param {Record<string, unknown>} set
 * @param {string[]} [unset]
 * @returns {Promise<{ set: Record<string, unknown>, unset: string[] } | { refused: string }>}
 */
export async function heldAsked(lib, set, unset = []) {
    if ([...Object.keys(set), ...unset].some(key => key.startsWith(PRESENT))) return PRESENCE_REFUSED;
    /** @type {Record<string, unknown>} */
    const kept = {};
    const gone = [...unset];
    for (const [key, value] of Object.entries(set)) {
        if (!key.startsWith(LOREBOOK)) {
            if (typeof value === 'string' && value.startsWith(LINK_MARK)) return { refused: `Not a value for ${key}.` };
            kept[key] = value;
        } else if (value === true) {
            const id = key.slice(LOREBOOK.length);
            const [book] = /^\d+$/.test(id) ? await lib.entities([BigInt(id)], { fields: [], lists: [] }) : [];
            if (book?.type !== TYPE.book || book.binned) return { refused: 'That lorebook is gone.' };
            kept[lorebookKey(id)] = lorebookValue(id);
        } else {
            gone.push(key);
        }
    }
    return { set: kept, unset: gone };
}

/**
 * Goes to the start a page asks for.
 * @param {Pick<ViewContext, 'user' | 'actsFor'>} context
 * @param {import('@st/protocol').ChatStart} start
 * @returns {Promise<Written>} outcome: the history
 */
export async function beginAsked({ user, actsFor }, { people, hold }) {
    const { lib, chats } = await userStore(/** @type {any} */ (user.directories), user.handle);
    if (
        !(await areCharacters(
            lib,
            people.map((person) => person.character),
        ))
    )
        return { refused: NO_CHARACTER };
    const asked = await heldAsked(lib, hold);
    if ('refused' in asked) return asked;
    const chosen = new Map(people.map(({ character, muted }) => [character, { character: BigInt(character), muted }]));
    const tree = await chats.begin({
        people: [...chosen.values()],
        set: asked.set,
        actor: { user: user.handle, session: actsFor },
    });
    return { outcome: { history: String(tree) } };
}

/**
 * @param {Map<string, string>} held
 * @returns {Person[]} in order
 */
function peopleIn(held) {
    return [...held]
        .filter(([key]) => key.startsWith(PRESENT))
        .map(([key, json]) => {
            const { order, muted } = /** @type {{ order: number, muted?: boolean }} */ (JSON.parse(json));
            return { character: BigInt(key.slice(PRESENT.length)), order, muted };
        })
        .sort((a, b) => a.order - b.order || Number(a.character - b.character))
        .map(({ character, order, muted = false }) => ({ character, order, muted }));
}

/**
 * What to write so that `people` are present in that order. Past a start, where equal people make equal starts, whoever
 * can keep their number does, so that one person's change isn't also one to the others.
 * @param {Person[]} people
 * @param {boolean} isStart
 * @returns {import('./chat-engine.js').StateOp[]}
 */
function presenceOf(people, isStart) {
    let last = -1;
    return people.map(({ character, order, muted }) => {
        last = !isStart && order !== undefined && order > last ? order : last + 1;
        return { key: presentKey(character), value: JSON.parse(presentJson(last, muted)) };
    });
}

/**
 * @param {ChatContext} chat
 * @param {{ at?: string | null, how?: import('./state-changes.js').How }} where `at`: as for `pointNamed`
 * @param {(now: Person[]) => { people?: Person[], set?: Record<string, unknown>, unset?: string[] }} change `people`:
 *   everyone who is present then, in order
 * @returns {Promise<Written>} outcome: a `Changed` (@st/chats/protocol)
 */
export async function changePoint(chat, { at, how }, change) {
    const point = await pointNamed(chat, at);
    if (!point) return { refused: NO_MESSAGE };
    const changed = await changeState(chat.store, {
        ...point,
        how,
        actor: chat.session.actor(),
        change: (held) => {
            const now = peopleIn(held);
            const { people, set = {}, unset = [] } = change(now);
            const left = people
                ? now.filter(({ character }) => !people.some((person) => person.character === character))
                : [];
            return [
                ...left.map(({ character }) => ({ key: presentKey(character) })),
                ...presenceOf(people ?? [], point.at === null),
                ...Object.entries(set).map(([key, value]) => ({ key, value })),
                ...unset.map((key) => ({ key })),
            ];
        },
    });
    return changedSaid(changed);
}

/**
 * @param {import('./state-changes.js').Changed} changed
 * @returns {Written}
 */
export function changedSaid(changed) {
    if (!changed.ok) return refusedFor(changed.reason);
    const { done, others, tree } = changed;
    return { outcome: { done, others, history: String(tree) } };
}
