/**
 * Whom the user plays. Everything that asks for the persona of a prompt, a name macro, a lorebook or the next message
 * asks here.
 */
import { isByUser } from './chat-codec.js';
import { presentIds } from './present.js';
import { idIn, resolveSettingsFor, settingsContextOf } from './settings-reads.js';
import { PRESET_LEVEL } from './settings-cascade.js';
import { pointOfSession } from './settings-places.js';
import { userStore } from './user-stores.js';
import { PERSONA } from '../packages/features/personas/settings.js';

/** Levels that say it for this very place, so before what is written there. */
const STATED_HERE = Object.freeze(['tab', 'here', 'bookmarks']);

const FIRST_READ = 16;

/**
 * @typedef {object} PlayedAt
 * @property {bigint | null} id a character in the library; null where the user plays none
 * @property {'settings' | 'message' | null} from
 * @property {string | null} level the level whose setting says it, or names a character that is gone
 * @property {bigint | null} gone the character that setting names, where there is nobody else
 */

/**
 * Those the messages above the point say the user played, the nearest first.
 * @param {import('./chat-engine.js').ChatEngine} chats
 * @param {import('./held.js').Point} point
 * @returns {AsyncGenerator<bigint>}
 */
async function* playedInMessages(chats, { at }) {
    for (let next = at, limit = FIRST_READ; next !== null; limit *= 4) {
        /** @type {bigint[]} */
        const ids = await chats.store.chatQuery('pathEnd', { at: next, limit });
        const stored = await chats.stored(ids);
        for (const id of ids.toReversed()) {
            const message = stored.get(id);
            if (message && !message.damaged && typeof message.speaker === 'bigint' && isByUser(message)) yield message.speaker;
        }
        next = stored.get(ids[0])?.parent ?? null;
    }
}

/**
 * The character the user plays at a point: whom the state (or the tab) says, else whom the nearest user message above
 * says, else the one the settings give there. One that is gone is passed over, as is a message that doesn't say.
 * @param {import('./users.js').UserDirectoryList} directories
 * @param {object} of
 * @param {import('./held.js').Point | null} [of.point] default: where the tab is
 * @param {bigint | null} [of.character] whose settings count where nobody is present
 * @param {{ actsFor: string, device: string | null } | null} [of.tab]
 * @param {Record<string, any>[]} [of.above] the messages to look through in place of those stored above the point
 * @returns {Promise<PlayedAt>}
 */
export async function playedAt(directories, { point: given = null, character = null, tab = null, above }) {
    const { lib, chats } = await userStore(directories);
    const point = given ?? await pointOfSession(chats, tab?.actsFor);
    const present = point === null ? [] : await presentIds(lib.store, point);
    // The same for everyone who may reply, so that several present are talked to by one.
    const settingsOf = present.length === 0 ? character : present.length === 1 ? present[0].id : null;
    const context = await settingsContextOf(directories, { character: settingsOf, point, tab });
    const isThere = async (/** @type {bigint} */ id) => await lib.character(id, { fields: [], lists: [] }) !== null;
    /** @param {import('./settings-reads.js').SettingsContext} where */
    const named = async where => {
        const { value, level, place } = resolveSettingsFor(directories, where, [PERSONA.name])[PERSONA.name];
        const id = idIn(value);
        return { id, level: level === PRESET_LEVEL ? `${PRESET_LEVEL}:${place}` : level, isThere: id !== null && await isThere(id) };
    };

    const stated = await named(context);
    const isStatedHere = STATED_HERE.includes(stated.level);
    if (isStatedHere && stated.isThere) return { id: stated.id, from: 'settings', level: stated.level, gone: null };

    const spoken = above === undefined
        ? point === null ? [] : playedInMessages(chats, point)
        : above.toReversed().flatMap(message => (message.is_user ? idIn(message.speaker) ?? [] : []));
    const passed = new Set();
    for await (const id of spoken) {
        if (passed.has(id)) continue;
        if (await isThere(id)) return { id, from: 'message', level: null, gone: null };
        passed.add(id);
    }

    const inUse = isStatedHere ? await named({ ...context, places: context.places?.filter(({ level }) => !STATED_HERE.includes(level)) }) : stated;
    if (inUse.isThere) return { id: inUse.id, from: 'settings', level: inUse.level, gone: null };
    return { id: null, from: null, level: stated.id === null ? null : stated.level, gone: stated.id };
}
