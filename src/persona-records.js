import { PERSONA_DESCRIPTION_DEPTH, PERSONA_DESCRIPTION_POSITION, PERSONA_DESCRIPTION_ROLE } from '../packages/features/personas/settings.js';
import { FIELD, TYPE } from './library-codes.js';
import { idIn, resolveSettingsFor } from './settings-reads.js';
import { characterPlace } from './settings-places.js';
import { userStore } from './user-stores.js';

/**
 * @typedef {{ id: bigint, name: string, avatar: string, description: string }} Persona
 * @typedef {{ position: string, depth: number, role: string }} DescriptionPlace values of the settings in packages/features/personas/settings.js
 */

/**
 * The character as whom the user plays.
 * @param {import('./library-engine.js').LibraryEngine} lib
 * @param {bigint} character
 * @returns {Promise<Persona | null>} null if it is gone or in the recycle bin
 */
export async function personaOf(lib, character) {
    const [e] = await lib.entities([character], { fields: [FIELD.name, FIELD.description], lists: [] });
    if (!e || e.type !== TYPE.character || e.binned) return null;
    const text = (/** @type {number} */ field) => e.values.find(v => v.field === field)?.text ?? '';
    return { id: e.id, name: text(FIELD.name), avatar: e.key, description: text(FIELD.description) };
}

/**
 * Where a persona's description goes: as the context's settings have it with what that character states in place of
 * what the one who speaks does.
 * @param {import('./users.js').UserDirectoryList} directories
 * @param {import('./settings-reads.js').SettingsContext} context
 * @param {bigint} character
 * @returns {Promise<DescriptionPlace>}
 */
export async function descriptionPlaceOf(directories, context, character) {
    const { lib } = await userStore(directories);
    const own = await characterPlace(lib, character);
    const others = (context.places ?? []).filter(place => place.level !== 'character');
    const names = [PERSONA_DESCRIPTION_POSITION, PERSONA_DESCRIPTION_DEPTH, PERSONA_DESCRIPTION_ROLE].map(({ name }) => name);
    const answers = resolveSettingsFor(directories, { ...context, places: own ? [...others, own.place] : others }, names);
    const [position, depth, role] = names.map(name => answers[name].value);
    return { position: String(position), depth: Number(depth), role: String(role) };
}

/**
 * @param {import('./users.js').UserDirectoryList} directories
 * @param {import('./settings-reads.js').SettingsContext} context
 * @returns {Promise<Persona | null>} whom the user plays there
 */
export async function personaIn(directories, context) {
    const id = idIn(resolveSettingsFor(directories, context, ['persona']).persona.value);
    return id === null ? null : personaOf((await userStore(directories)).lib, id);
}
