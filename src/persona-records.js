import { FIELD } from './library-codes.js';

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
