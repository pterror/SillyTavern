import { TYPE } from './library-codes.js';
import { settingsDocumentOf } from './settings-documents.js';
import { readSettingsAtPaths } from './settings-store.js';
import { PERSONA_MAP_PATHS } from './settings-model/settings-compat.js';

/** @typedef {Partial<import('./settings-model/personas.js').PersonaRecord>} PersonaRecord */

/**
 * Persona records by avatar. When the settings document isn't open, falls back to the stored upstream maps
 * (`PERSONA_MAP_PATHS`), like `readSettingsFor`: name from the names map, other fields from descriptions/data.
 * @param {import('./users.js').UserDirectoryList} directories
 * @returns {Readonly<Record<string, PersonaRecord>>}
 */
export function personaRecordsOf(directories) {
    const document = settingsDocumentOf(directories);
    if (document) return Object.fromEntries(document.model().entities.filter(e => e.type === TYPE.persona).map(e => [e.key, /** @type {PersonaRecord} */ (e.values)]));
    const stored = readSettingsAtPaths(directories, [...PERSONA_MAP_PATHS]);
    const [names, descriptions, data] = PERSONA_MAP_PATHS.map(path => /** @type {Record<string, any>} */ (stored[path] && typeof stored[path] === 'object' ? stored[path] : {}));
    const avatars = new Set([...Object.keys(names), ...Object.keys(descriptions), ...Object.keys(data)]);
    return Object.fromEntries([...avatars].map(avatar => {
        const record = { ...descriptions[avatar], ...data[avatar] };
        return [avatar, typeof names[avatar] === 'string' ? { ...record, name: names[avatar] } : record];
    }));
}
