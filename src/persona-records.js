import { FIELD } from './library-codes.js';
import { idIn, resolveSettingsFor } from './settings-reads.js';
import { userStore } from './user-stores.js';

/** @typedef {{ id: bigint, name: string, avatar: string, description: string }} Persona */

/**
 * The character as whom the user plays.
 * @param {import('./library-engine.js').LibraryEngine} lib
 * @param {bigint} character
 * @returns {Promise<Persona | null>} null if it is gone or in the recycle bin
 */
export async function personaOf(lib, character) {
    const e = await lib.character(character, { fields: [FIELD.name, FIELD.description], lists: [] });
    if (!e) return null;
    const text = (/** @type {number} */ field) => e.values.find(v => v.field === field)?.text ?? '';
    return { id: e.id, name: text(FIELD.name), avatar: e.key, description: text(FIELD.description) };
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
