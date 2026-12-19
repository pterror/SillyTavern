import { TYPE } from '../library-codes.js';
import { draft, without } from './entity-draft.js';

/**
 * The active persona is the `persona` setting (a persona key), stated on the cascade like any setting. Upstream's
 * `default_persona` (else `user_avatar`) becomes the user's statement; each character's or group's first connected
 * persona becomes that owner's.
 * @typedef {import('./entity-draft.js').EntityDraft} EntityDraft
 * @typedef {{ type: 'character' | 'group', id: string }} PersonaConnection
 * @typedef {object} PersonaRecord upstream's `persona_descriptions` entry
 * @property {string} name
 * @property {string} description
 * @property {number} position `persona_description_positions` value
 * @property {number} depth
 * @property {number} role
 * @property {string} lorebook world name
 * @property {string} title
 * @typedef {object} UpstreamPersonaSettings
 * @property {Record<string, string>} [personas]
 * @property {Record<string, Record<string, any>>} [persona_descriptions]
 * @property {Record<string, Record<string, any>>} [persona_data]
 * @property {string | null} [default_persona]
 * @property {string} [user_avatar]
 * @property {string} [username]
 * @typedef {object} PersonasFromUpstream
 * @property {EntityDraft[]} personas
 * @property {string | undefined} inUse user-level `persona` statement
 * @property {{ owner: PersonaConnection, persona: string }[]} connected per-owner `persona` statements
 * @property {string | undefined} username
 * @property {string[]} warnings
 */

/**
 * @param {UpstreamPersonaSettings} settings
 * @returns {PersonasFromUpstream}
 */
export function personasFromUpstream(settings) {
    /** @type {string[]} */
    const warnings = [];
    const data = settings.persona_data ?? {};
    const names = settings.personas ?? {};
    const descriptions = settings.persona_descriptions ?? {};
    const avatars = [...new Set([...Object.keys(data), ...Object.keys(names), ...Object.keys(descriptions)])];
    /** @type {Map<string, { owner: PersonaConnection, persona: string }>} */
    const connected = new Map();
    const personas = avatars.map((avatar) => {
        const record = data[avatar] ?? { ...descriptions[avatar], name: names[avatar] ?? descriptions[avatar]?.name ?? '' };
        for (const connection of Array.isArray(record.connections) ? record.connections : []) {
            if (!connection || (connection.type !== 'character' && connection.type !== 'group') || typeof connection.id !== 'string') {
                warnings.push(`persona ${JSON.stringify(avatar)}: dropped connection without character or group: ${JSON.stringify(connection)}`);
                continue;
            }
            const owner = `${connection.type}:${connection.id}`;
            const had = connected.get(owner);
            if (!had) connected.set(owner, { owner: { type: connection.type, id: connection.id }, persona: avatar });
            else if (had.persona !== avatar) warnings.push(`${owner}: dropped persona ${JSON.stringify(avatar)}; already connected to ${JSON.stringify(had.persona)}`);
        }
        return draft(TYPE.persona, avatar, without(record, ['connections']));
    });
    const inUse = typeof settings.default_persona === 'string' && settings.default_persona !== '' ? settings.default_persona : settings.user_avatar;
    const hasEntry = inUse !== undefined && avatars.includes(inUse);
    return {
        personas,
        inUse,
        connected: [...connected.values()],
        username: hasEntry ? undefined : settings.username,
        warnings,
    };
}

/**
 * @param {EntityDraft[]} personas
 * @param {{ inUse?: unknown, connected?: { owner: PersonaConnection, persona: string }[], username?: string }} statements
 *   `inUse`: resolved `persona` value
 * @returns {{ persona_data: Record<string, Record<string, unknown>>, personas: Record<string, unknown>, persona_descriptions: Record<string, Record<string, unknown>>, username: string | undefined }}
 */
export function personasToUpstream(personas, statements) {
    /** @type {Map<string, PersonaConnection[]>} */
    const connectionsOf = new Map();
    for (const { owner, persona } of statements.connected ?? []) {
        if (!connectionsOf.has(persona)) connectionsOf.set(persona, []);
        connectionsOf.get(persona).push({ ...owner });
    }
    /** @type {Record<string, Record<string, unknown>>} */
    const persona_data = {};
    for (const persona of personas) {
        persona_data[persona.key] = { ...persona.values, connections: connectionsOf.get(persona.key) ?? [] };
    }
    const inUse = typeof statements.inUse === 'string' ? persona_data[statements.inUse] : undefined;
    return {
        persona_data,
        personas: Object.fromEntries(Object.entries(persona_data).map(([avatar, record]) => [avatar, record.name])),
        persona_descriptions: structuredClone(persona_data),
        username: inUse ? /** @type {string} */ (inUse.name) : statements.username,
    };
}
