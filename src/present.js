/**
 * Who is present at a point of a history. Everything that asks who may speak, whose definitions a prompt has or whose
 * lorebooks are read asks here.
 */
import { FIELD, TYPE } from './library-codes.js';
import { PRESENT, heldUnder } from './held.js';
import {
    REPLIES_ALLOW_SELF, REPLIES_AUTOMATIC_DELAY, REPLIES_CHOOSING, REPLIES_DEFINITIONS, REPLIES_DEFINITIONS_PREFIX, REPLIES_DEFINITIONS_SUFFIX,
} from '../packages/features/replies/settings.js';

/** @typedef {import('./library-engine.js').LibraryEngine} LibraryEngine */
/** @typedef {import('./held.js').Point} Point */

/**
 * @typedef {object} Person
 * @property {bigint} id
 * @property {string} avatar
 * @property {string} name
 * @property {boolean} muted takes no turn unless asked by the user
 */

/** Values of `REPLIES_CHOOSING`: how the next speakers are chosen when nobody is asked. */
export const CHOOSING = Object.freeze({ natural: 'natural', list: 'list', manual: 'manual', pooled: 'pooled' });

/** Values of `REPLIES_DEFINITIONS`: whose definitions a prompt has. `unmuted` includes a muted speaker. */
export const DEFINITIONS = Object.freeze({ speaker: 'speaker', unmuted: 'unmuted', everyone: 'everyone' });

/**
 * @typedef {object} Present
 * @property {Person[]} people in order
 * @property {boolean} several more than one person is present
 * @property {string} title what `{{char}}` is where nobody speaks: everyone present
 * @property {Person | null} speaker the person asked for, whether or not they are among `people`
 */

/**
 * @typedef {object} ReplyRules
 * @property {string} choosing one of `CHOOSING`
 * @property {boolean} allowSelf whoever spoke last may be chosen again
 * @property {{ of: string, prefix: string, suffix: string }} definitions `of`: one of `DEFINITIONS`; `prefix` and `suffix`
 *   go around each person's definition
 * @property {number} automaticDelay seconds between automatic replies
 */

export const REPLY_RULE_SETTINGS = Object.freeze([
    REPLIES_CHOOSING, REPLIES_ALLOW_SELF, REPLIES_DEFINITIONS, REPLIES_DEFINITIONS_PREFIX, REPLIES_DEFINITIONS_SUFFIX, REPLIES_AUTOMATIC_DELAY,
].map(declaration => declaration.name));

/**
 * @param {Record<string, { value?: unknown } | undefined>} answers of `REPLY_RULE_SETTINGS`, resolved
 * @returns {ReplyRules}
 */
export function replyRulesOf(answers) {
    const valueOf = (/** @type {import('../packages/features/settings/setting.js').SettingDeclaration} */ { name, schema }) => answers[name]?.value ?? schema.default;
    const oneOf = (/** @type {Record<string, string>} */ known, /** @type {import('../packages/features/settings/setting.js').SettingDeclaration} */ declaration) => {
        const value = String(valueOf(declaration));
        return Object.hasOwn(known, value) ? value : String(declaration.schema.default);
    };
    return {
        choosing: oneOf(CHOOSING, REPLIES_CHOOSING),
        allowSelf: valueOf(REPLIES_ALLOW_SELF) === true,
        definitions: {
            of: oneOf(DEFINITIONS, REPLIES_DEFINITIONS),
            prefix: String(valueOf(REPLIES_DEFINITIONS_PREFIX)), suffix: String(valueOf(REPLIES_DEFINITIONS_SUFFIX)),
        },
        automaticDelay: Number(valueOf(REPLIES_AUTOMATIC_DELAY)),
    };
}

/** The character asked to speak isn't in the library. */
export class NotInLibrary extends Error {}

/**
 * Ids and muted flags in order; no character is read, so one that is gone is still among them.
 * @param {any} store the engine's
 * @param {Point} point
 * @returns {Promise<{ id: bigint, order: number, muted: boolean }[]>}
 */
export async function presentIds(store, point) {
    return (await heldUnder(store, point, PRESENT)).flatMap(({ field, json }) => {
        const id = field.slice(PRESENT.length);
        if (!/^\d+$/.test(id)) return [];
        const { order = 0, muted = false } = JSON.parse(json) ?? {};
        return [{ id: BigInt(id), order: Number(order), muted: muted === true }];
    }).sort((a, b) => a.order - b.order || (a.id < b.id ? -1 : 1));
}

/**
 * Those of `listed` that are in the library, with their names.
 * @param {LibraryEngine} lib
 * @param {{ id: bigint, muted: boolean }[]} listed
 * @param {{ shown?: boolean }} [o]
 * @returns {Promise<Person[]>}
 */
async function named(lib, listed, { shown = false } = {}) {
    const entities = listed.length ? await lib.entities(listed.map(person => person.id), { fields: [FIELD.name], lists: [] }) : [];
    return listed.flatMap(({ id, muted }, i) => {
        const e = entities[i];
        if (!e || e.type !== TYPE.character || e.binned || (shown && e.damaged)) return [];
        return [{ id, avatar: e.key, name: e.values.find(v => v.field === FIELD.name)?.text ?? '', muted }];
    });
}

/**
 * @param {LibraryEngine} lib
 * @param {Point | null} point null: nobody is, as for text generated outside a chat
 * @param {{ speaker?: bigint | null, shown?: boolean }} [o] `speaker`: the character who speaks; `shown`: for display only,
 *   so what is damaged or missing is left out instead of throwing
 * @returns {Promise<Present>}
 * @throws {NotInLibrary}
 */
export async function presentAt(lib, point, { speaker = null, shown = false } = {}) {
    const listed = point === null ? [] : await presentIds(lib.store, point);
    const outside = speaker !== null && !listed.some(person => person.id === speaker);
    const all = await named(lib, outside ? [...listed, { id: speaker, muted: false }] : listed, { shown });
    const speaks = speaker === null ? null : all.find(person => person.id === speaker) ?? null;
    if (speaker !== null && speaks === null && !shown) throw new NotInLibrary(`Character not found: ${speaker}`);
    const people = outside ? all.filter(person => person.id !== speaker) : all;
    return { people, several: people.length > 1, title: people.map(person => person.name).join(', '), speaker: speaks };
}
