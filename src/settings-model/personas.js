import { TYPE } from '../library-codes.js';
import { draft, without } from './entity-draft.js';

/**
 * The persona in use is the setting `user_avatar`, a persona's key, stated along the cascade like any other setting.
 * Upstream's persona choices are read as its statements: the default persona (else the current one) as the user's,
 * each character's or group's connected persona as that owner's, the first of several.
 * @typedef {import('./entity-draft.js').EntityDraft} EntityDraft
 * @typedef {{ type: 'character' | 'group', id: string }} PersonaConnection
 * @typedef {object} PersonaRecord a persona as upstream's settings keep it
 * @property {string} name
 * @property {string} description
 * @property {number} position where the description goes (`persona_description_positions`)
 * @property {number} depth
 * @property {number} role
 * @property {string} lorebook the name of the persona's world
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
 * @property {string | undefined} inUse the user's statement of the persona in use
 * @property {{ owner: PersonaConnection, persona: string }[]} connected each owner's statement of it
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
                warnings.push(`persona ${JSON.stringify(avatar)}: a connection that names no character or group is dropped: ${JSON.stringify(connection)}`);
                continue;
            }
            const owner = `${connection.type}:${connection.id}`;
            const had = connected.get(owner);
            if (!had) connected.set(owner, { owner: { type: connection.type, id: connection.id }, persona: avatar });
            else if (had.persona !== avatar) warnings.push(`${owner}: persona ${JSON.stringify(avatar)} is dropped, as its persona is ${JSON.stringify(had.persona)}`);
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
 *   `inUse`: the persona in use as resolved where the settings are read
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
