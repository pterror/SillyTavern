import { CHOOSING } from './present.js';

/** @typedef {import('./present.js').Person} Person */

/**
 * What was said, as the choice needs it.
 * @typedef {object} Said
 * @property {string} typed what the user sends with the turn; '' when nothing
 * @property {() => AsyncIterable<Record<string, any>>} up the chat's messages above the reply, last first
 */

/** Whoever wrote the message to swipe or continue isn't known, or isn't in the library anymore. */
export class SpeakerUnknown extends Error {}

const TALKATIVENESS = 0.5;
const NARRATOR = 'narrator';

/** @param {string} text */
const wordsOf = text => (text.match(/\b\w+\b/g) ?? []).map(word => word.toLowerCase());

/**
 * @template T
 * @param {T[]} all
 * @param {() => number} random
 * @returns {T[]}
 */
function shuffled(all, random) {
    const mixed = [...all];
    for (let i = mixed.length - 1; i > 0; i--) {
        const j = Math.floor(random() * (i + 1));
        [mixed[i], mixed[j]] = [mixed[j], mixed[i]];
    }
    return mixed;
}

/**
 * @template T
 * @param {T[]} all
 * @param {() => number} random
 * @returns {T[]} one of them; none of none
 */
const oneOf = (all, random) => (all.length ? [all[Math.floor(random() * all.length)]] : []);

/** @param {Record<string, any>} message */
const spokeAsPerson = message => !message.is_user && !message.is_system && message.extra?.type !== NARRATOR;

/**
 * @param {Said} said
 * @returns {Promise<Record<string, any> | undefined>}
 */
async function lastOf(said) {
    for await (const message of said.up()) return message;
    return undefined;
}

/**
 * Whoever wrote the last message, passing over the user's.
 * @param {Said} said
 * @param {boolean} [system] whether a system message may be theirs
 * @returns {Promise<{ avatar: string | null, byUser: boolean }>} `avatar`: null when the message doesn't say; `byUser`: nobody else's was found
 */
async function lastSpeaker(said, system = false) {
    for await (const message of said.up()) {
        if (!spokeAsPerson(message) && !(system && message.is_system && !message.is_user && message.extra?.type !== NARRATOR)) continue;
        return { avatar: message.original_avatar ?? null, byUser: false };
    }
    return { avatar: null, byUser: true };
}

/**
 * Everyone named in the text, in the order they are named, and then each of the others with the chance their
 * talkativeness gives, in random order. Someone always speaks.
 * @param {Person[]} people
 * @param {{ said: Said, allowSelf: boolean, talkativeness: (people: Person[]) => Promise<Map<string, number>>, random: () => number }} by
 */
async function natural(people, { said, allowSelf, talkativeness, random }) {
    const last = await lastOf(said);
    const text = said.typed || (last && !last.is_system ? String(last.mes ?? '') : '');
    const justSpoke = !said.typed && !allowSelf && last && !last.is_user ? last.original_avatar : undefined;
    const others = people.filter(person => person.avatar !== justSpoke);
    const named = wordsOf(text).flatMap(word => others.find(person => wordsOf(person.name).includes(word)) ?? []);
    const talks = await talkativeness(others);
    const chanceOf = (/** @type {Person} */ person) => talks.get(person.avatar) ?? TALKATIVENESS;
    const rolled = shuffled(others, random).filter(person => chanceOf(person) >= random());
    const chosen = [...new Set([...named, ...rolled])];
    if (chosen.length) return chosen;
    const talkative = others.filter(person => chanceOf(person) > 0);
    return oneOf(talkative.length ? talkative : people, random);
}

/**
 * One of those who haven't spoken since the user did, else anyone but the last to speak.
 * @param {Person[]} people
 * @param {{ said: Said, random: () => number }} by
 */
async function pooled(people, { said, random }) {
    const spoken = new Set();
    /** @type {string | undefined} */
    let last;
    if (!said.typed) {
        for await (const message of said.up()) {
            if (message.is_user) break;
            if (!spokeAsPerson(message) || !message.original_avatar) continue;
            last ??= message.original_avatar;
            spoken.add(message.original_avatar);
            if (people.every(person => spoken.has(person.avatar))) break;
        }
    }
    const silent = people.filter(person => !spoken.has(person.avatar));
    if (silent.length) return oneOf(silent, random);
    return oneOf(people.length > 1 ? people.filter(person => person.avatar !== last) : people, random);
}

/**
 * Who replies, in order. Empty when nobody does.
 * @param {string} type the generation's
 * @param {import('./present.js').Present} present
 * @param {object} by
 * @param {Said} by.said
 * @param {(people: Person[]) => Promise<Map<string, number>>} by.talkativeness from 0 to 1 by avatar; absent where not set
 * @param {() => number} [by.random]
 * @returns {Promise<{ avatar: string }[]>}
 * @throws {SpeakerUnknown}
 */
export async function nextSpeakers(type, present, { said, talkativeness, random = Math.random }) {
    const { people, speaker, choosing, allowSelf } = present;
    if (speaker) return [speaker];
    if (type === 'swipe' || type === 'continue') {
        if (!present.several && people.length) return people;
        const { avatar, byUser } = await lastSpeaker(said);
        if (byUser) return oneOf(people, random);
        if (avatar === null) throw new SpeakerUnknown('This message doesn\'t say which character wrote it, so another reply in its place can\'t be generated.');
        return [{ avatar }];
    }
    if (type === 'quiet') {
        if (!present.several) return people;
        const { avatar, byUser } = await lastSpeaker(said, true);
        if (avatar !== null) return [{ avatar }];
        return byUser ? oneOf(people, random) : people.slice(0, 1);
    }
    if (type === 'impersonate') return oneOf(people, random);
    const unmuted = people.filter(person => !person.muted);
    if (choosing === CHOOSING.manual) return said.typed ? [] : oneOf(unmuted, random);
    if (unmuted.length < 2 || choosing === CHOOSING.list) return unmuted;
    return choosing === CHOOSING.pooled ? pooled(unmuted, { said, random }) : natural(unmuted, { said, allowSelf, talkativeness, random });
}
