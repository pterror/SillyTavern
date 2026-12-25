/**
 * Who is present in a chat. Everything that asks who may speak, whose definitions a prompt has or whose books are read
 * asks here; nothing else reads a group for it.
 */
import { FIELD, TYPE } from './library-codes.js';

/** @typedef {import('./library-engine.js').LibraryEngine} LibraryEngine */

/**
 * @typedef {object} Person
 * @property {bigint} id
 * @property {string} avatar
 * @property {string} name
 * @property {boolean} muted takes no turn unless asked by the user
 */

/** How the next speakers are chosen when nobody is asked. */
export const CHOOSING = Object.freeze({ natural: 'natural', list: 'list', manual: 'manual', pooled: 'pooled' });
const CHOOSING_OF_STORED = Object.freeze({ 0: CHOOSING.natural, 1: CHOOSING.list, 2: CHOOSING.manual, 3: CHOOSING.pooled });

/** Whose definitions a prompt has. `unmuted` includes a muted speaker. */
export const DEFINITIONS = Object.freeze({ speaker: 'speaker', unmuted: 'unmuted', everyone: 'everyone' });
const DEFINITIONS_OF_STORED = Object.freeze({ 0: DEFINITIONS.speaker, 1: DEFINITIONS.unmuted, 2: DEFINITIONS.everyone });

const AUTOMATIC_DELAY_SECONDS = 5;

/**
 * @typedef {object} Present
 * @property {Person[]} people in order
 * @property {boolean} several more than one person is present
 * @property {string} title what `{{char}}` is where nobody speaks: the group's name with several present
 * @property {Person | null} speaker the person asked for, whether or not they are among `people`
 * @property {string} choosing one of `CHOOSING`
 * @property {boolean} allowSelf whoever spoke last may be chosen again
 * @property {{ of: string, prefix: string, suffix: string }} definitions `of`: one of `DEFINITIONS`; `prefix` and `suffix`
 *   go around each person's definition
 * @property {number} automaticDelay seconds between automatic replies
 * @property {{ avatar: string | null, groupId: string | null }} owner whose settings and chat these are
 */

/** A chat's owner, or the character asked to speak, that isn't in the library. */
export class NotInLibrary extends Error {}

/**
 * Ids and muted flags only; no character is read.
 * @param {LibraryEngine} lib
 * @param {{ avatar?: string | null, groupId?: string | null }} owner
 * @returns {Promise<{ people: Omit<Person, 'name'>[], group: Record<string, any> | null } | null>} null: no such owner
 */
export async function peopleOf(lib, { avatar = null, groupId = null }) {
    const group = groupId === null ? null : await lib.groupValuesOf(groupId);
    if (groupId !== null && group === null) return null;
    const listed = (/** @type {unknown} */ list) => (Array.isArray(list) ? list.filter(each => typeof each === 'string') : []);
    const avatars = group === null ? (avatar === null ? [] : [avatar]) : listed(group.members);
    const muted = new Set(listed(group?.disabled_members));
    const ids = avatars.length ? await lib.ids(TYPE.character, avatars) : [];
    if (group === null && ids[0] === null) return null;
    return {
        people: avatars.flatMap((each, i) => (ids[i] === null || ids[i] === undefined ? [] : [{ id: ids[i], avatar: each, muted: muted.has(each) }])),
        group,
    };
}

/**
 * `peopleOf` the owner of a chat tree.
 * @param {LibraryEngine} lib
 * @param {bigint} tree
 * @returns {Promise<{ owner: { avatar: string | null, groupId: string | null }, people: Omit<Person, 'name'>[] } | null>}
 */
export async function peopleOfTree(lib, tree) {
    const [key] = await lib.store.libraryKeys([tree]);
    if (!key || (key.type !== TYPE.group && key.type !== TYPE.character)) return null;
    const owner = key.type === TYPE.group ? { avatar: null, groupId: key.key } : { avatar: key.key, groupId: null };
    const found = await peopleOf(lib, owner);
    return found && { owner, people: found.people };
}

/**
 * @param {LibraryEngine} lib
 * @param {{ avatar?: string | null, groupId?: string | null }} of `groupId`: the chat's group; `avatar`: the chat's
 *   character, or with a group the one who speaks
 * @param {{ shown?: boolean }} [o] `shown`: for display only, so what is damaged or missing is left out instead of throwing
 * @returns {Promise<Present>}
 * @throws {NotInLibrary}
 */
export async function presentIn(lib, { avatar = null, groupId = null }, { shown = false } = {}) {
    const found = await peopleOf(lib, { avatar, groupId });
    if (found === null && !shown) throw new NotInLibrary(groupId === null ? `Character not found: ${avatar}` : `Group not found: ${groupId}`);
    const { group, people: listed } = found ?? { group: null, people: [] };
    const outside = avatar !== null && !listed.some(person => person.avatar === avatar) ? (await lib.ids(TYPE.character, [avatar]))[0] : null;
    const all = outside === null || outside === undefined ? listed : [...listed, { id: outside, avatar: /** @type {string} */ (avatar), muted: false }];
    const entities = all.length ? await lib.entities(all.map(person => person.id), { fields: [FIELD.name], lists: [] }) : [];
    /** @type {Person[]} */
    const named = all.flatMap((person, i) => {
        const e = entities[i];
        if (!e || (shown && e.damaged)) return [];
        const value = e.values.find(v => v.field === FIELD.name);
        return [{ ...person, name: value?.text ?? '' }];
    });
    const speaker = avatar === null ? null : named.find(person => person.avatar === avatar) ?? null;
    if (avatar !== null && speaker === null && !shown) throw new NotInLibrary(`Character not found: ${avatar}`);
    const people = outside === null || outside === undefined ? named : named.filter(person => person.id !== outside);
    return {
        people,
        several: people.length > 1,
        title: group === null || people.length === 1 ? people[0]?.name ?? '' : String(group.name ?? ''),
        speaker,
        choosing: CHOOSING_OF_STORED[/** @type {0} */ (Number(group?.activation_strategy ?? 0))] ?? CHOOSING.natural,
        allowSelf: Boolean(group?.allow_self_responses),
        definitions: {
            of: DEFINITIONS_OF_STORED[/** @type {0} */ (Number(group?.generation_mode ?? 0))] ?? DEFINITIONS.speaker,
            prefix: String(group?.generation_mode_join_prefix ?? ''), suffix: String(group?.generation_mode_join_suffix ?? ''),
        },
        automaticDelay: Number(group?.auto_mode_delay ?? AUTOMATIC_DELAY_SECONDS),
        owner: { avatar: groupId === null ? avatar : null, groupId },
    };
}
