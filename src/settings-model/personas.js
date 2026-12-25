import { singles, singlesOf } from '../settings-cascade.js';
import { schemaOf } from '../../public/scripts/setting-schemas.js';
import { PERSONA_DESCRIPTION_DEPTH, PERSONA_DESCRIPTION_POSITION, PERSONA_DESCRIPTION_ROLE } from '../../packages/features/personas/settings.js';

/**
 * Upstream's `persona_description_positions` and roles, and the settings a character states for them. Upstream moved
 * position 1 (after the character) into the prompt.
 */
const POSITIONS = new Map([[0, 'prompt'], [1, 'prompt'], [2, 'before_note'], [3, 'after_note'], [4, 'chat'], [9, 'none']]);
const ROLES = Object.freeze(['system', 'user', 'assistant']);
const DEFAULTS = Object.freeze({ position: 0, depth: 2, role: 0 });

/**
 * @typedef {{ type: 'character' | 'group', id: string }} PersonaConnection `id`: an avatar, or a group's id
 * @typedef {object} PersonaRecord upstream's `persona_descriptions` entry, with the name
 * @property {string} name
 * @property {string} title
 * @property {string} description
 * @property {number} position
 * @property {number} depth
 * @property {number} role
 * @property {string} lorebook its name
 * @typedef {object} UpstreamPersonaSettings
 * @property {Record<string, string>} [personas]
 * @property {Record<string, Record<string, any>>} [persona_descriptions]
 * @property {Record<string, Record<string, any>>} [persona_data]
 * @property {string | null} [default_persona]
 * @property {string} [user_avatar]
 * @property {string} [username]
 * @typedef {object} PersonasFromUpstream
 * @property {{ avatar: string, record: PersonaRecord }[]} personas
 * @property {string | undefined} inUse avatar of the persona in use; it may have no record
 * @property {{ owner: PersonaConnection, persona: string }[]} connected the persona to play in the owner's chats
 * @property {string | undefined} username
 * @property {string[]} warnings
 */

/**
 * @param {string} name
 * @param {unknown} described
 * @returns {PersonaRecord}
 */
export function personaRecord(name, described) {
    const d = /** @type {Record<string, unknown>} */ (described && typeof described === 'object' ? described : {});
    const text = (/** @type {unknown} */ value) => (typeof value === 'string' ? value : '');
    const number = (/** @type {unknown} */ value, /** @type {number} */ fallback) => (typeof value === 'number' && Number.isFinite(value) ? value : fallback);
    return {
        name,
        title: text(d.title),
        description: text(d.description),
        position: number(d.position, DEFAULTS.position),
        depth: number(d.depth, DEFAULTS.depth),
        role: number(d.role, DEFAULTS.role),
        lorebook: text(d.lorebook),
    };
}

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
        const described = data[avatar] ?? descriptions[avatar] ?? {};
        for (const connection of Array.isArray(described.connections) ? described.connections : []) {
            if (!connection || (connection.type !== 'character' && connection.type !== 'group') || typeof connection.id !== 'string') {
                warnings.push(`persona ${JSON.stringify(avatar)}: dropped connection without character or group: ${JSON.stringify(connection)}`);
                continue;
            }
            const owner = `${connection.type}:${connection.id}`;
            const had = connected.get(owner);
            if (!had) connected.set(owner, { owner: { type: connection.type, id: connection.id }, persona: avatar });
            else if (had.persona !== avatar) warnings.push(`${owner}: dropped persona ${JSON.stringify(avatar)}; already connected to ${JSON.stringify(had.persona)}`);
        }
        return { avatar, record: personaRecord(String(data[avatar]?.name ?? names[avatar] ?? described.name ?? ''), described) };
    });
    const inUse = typeof settings.default_persona === 'string' && settings.default_persona !== '' ? settings.default_persona : settings.user_avatar;
    return {
        personas,
        inUse,
        connected: [...connected.values()],
        username: inUse !== undefined && avatars.includes(inUse) ? undefined : settings.username,
        warnings,
    };
}

/**
 * @param {PersonaRecord} record
 * @returns {string} the card of the character it becomes
 */
export function cardOfPersona({ name, title, description }) {
    return JSON.stringify({
        spec: 'chara_card_v2', spec_version: '2.0',
        data: { name, description, extensions: title === '' ? {} : { title } },
    });
}

/**
 * Where the description goes, as the settings say it.
 * @param {PersonaRecord} record
 */
export const placeOf = ({ position, depth, role }) => ({ position: POSITIONS.get(position) ?? 'prompt', depth, role: ROLES[role] ?? 'system' });

/**
 * What the character states where the record differs from the defaults.
 * @param {PersonaRecord} record
 * @returns {import('../settings-cascade.js').Statement[]}
 */
export function statementsOfPersona(record) {
    const { position, depth, role } = placeOf(record);
    const stated = {
        [PERSONA_DESCRIPTION_POSITION.name]: position,
        [PERSONA_DESCRIPTION_DEPTH.name]: depth,
        [PERSONA_DESCRIPTION_ROLE.name]: role,
    };
    return singles(Object.fromEntries(Object.entries(stated).filter(([name, value]) => value !== schemaOf(name)?.default)));
}

/**
 * @param {any} card
 * @param {import('../settings-cascade.js').Statement[]} statements the character's own
 * @param {string} lorebook name of the main one
 * @returns {PersonaRecord}
 */
export function recordOfCharacter(card, statements, lorebook) {
    const stated = singlesOf({ statements });
    const data = card?.data ?? {};
    const position = [...POSITIONS].find(([, name]) => name === stated[PERSONA_DESCRIPTION_POSITION.name])?.[0];
    const role = ROLES.indexOf(/** @type {string} */ (stated[PERSONA_DESCRIPTION_ROLE.name]));
    return personaRecord(String(data.name ?? card?.name ?? ''), {
        title: data.extensions?.title,
        description: data.description ?? card?.description,
        position,
        depth: stated[PERSONA_DESCRIPTION_DEPTH.name],
        role: role === -1 ? undefined : role,
        lorebook,
    });
}
