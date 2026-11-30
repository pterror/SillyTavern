import { extension_prompt_roles, extension_prompt_types } from './prompt/injections.js';

export const CHAT_INJECTIONS_KEY = 'script_injects';

const INJECTION_KEY_PREFIX = 'script_inject_';

const MAX_INJECTION_LENGTH = 1_000_000;
const DEFAULT_DEPTH = 4;

/** @type {Readonly<Record<string, number>>} */
export const INJECTION_POSITIONS = Object.freeze({
    before: extension_prompt_types.BEFORE_PROMPT,
    after: extension_prompt_types.IN_PROMPT,
    chat: extension_prompt_types.IN_CHAT,
    none: extension_prompt_types.NONE,
});

/** @type {Readonly<Record<string, number>>} */
export const INJECTION_ROLES = Object.freeze({
    system: extension_prompt_roles.SYSTEM,
    user: extension_prompt_roles.USER,
    assistant: extension_prompt_roles.ASSISTANT,
});

const POSITIONS = new Set(Object.values(INJECTION_POSITIONS));
const ROLES = new Set(Object.values(INJECTION_ROLES));

/**
 * An injection as a chat stores it. `filter` is the source of an STscript closure that decided whether it applies.
 * @typedef {object} StoredInjection
 * @property {string} value
 * @property {number} position
 * @property {number} depth
 * @property {boolean} scan
 * @property {number} role
 * @property {string | null} [filter]
 */

/**
 * @param {unknown} value
 * @returns {Record<string, unknown>}
 */
function objectOr(value) {
    return value && typeof value === 'object' && !Array.isArray(value) ? /** @type {Record<string, unknown>} */ (value) : {};
}

/**
 * @param {Record<string, unknown> | null | undefined} chatMetadata
 * @returns {Record<string, Record<string, unknown>>}
 */
export function storedInjections(chatMetadata) {
    const stored = objectOr(chatMetadata?.[CHAT_INJECTIONS_KEY]);
    /** @type {Record<string, Record<string, unknown>>} */
    const out = {};
    for (const [id, entry] of Object.entries(stored)) {
        if (entry && typeof entry === 'object' && !Array.isArray(entry)) out[id] = /** @type {Record<string, unknown>} */ (entry);
    }
    return out;
}

/**
 * The injections of a chat that go into its prompts, by their prompt key. One with a filter never does: the filter can't
 * be evaluated.
 * @param {Record<string, unknown> | null | undefined} chatMetadata
 * @returns {import('./prompt/injections.js').Injections}
 */
export function chatInjections(chatMetadata) {
    /** @type {import('./prompt/injections.js').Injections} */
    const out = {};
    for (const [id, entry] of Object.entries(storedInjections(chatMetadata))) {
        const { value, position, depth, scan, role, filter } = entry;
        if (typeof filter === 'string' && filter.trim() !== '') continue;
        if (typeof value !== 'string' || value === '' || value.length > MAX_INJECTION_LENGTH) continue;
        if (typeof position !== 'number' || !POSITIONS.has(position)) continue;
        const hasDepth = Number.isInteger(depth) && /** @type {number} */ (depth) >= 0;
        if (!hasDepth && position === extension_prompt_types.IN_CHAT) continue;
        out[`${INJECTION_KEY_PREFIX}${id}`] = {
            value,
            position,
            depth: hasDepth ? /** @type {number} */ (depth) : 0,
            scan: scan === true,
            role: typeof role === 'number' && ROLES.has(role) ? role : extension_prompt_roles.SYSTEM,
        };
    }
    return out;
}

/**
 * @param {Record<string, unknown>} body `{ text, position?, depth?, role?, scan? }`: position 'before' | 'after' |
 *   'chat' | 'none' (default 'after'), role 'system' | 'user' | 'assistant' (default 'system'), depth a whole number
 *   of messages (default 4)
 * @returns {StoredInjection | string} the injection, or why the request is refused
 */
export function injectionOf(body) {
    const { text, position = 'after', depth = DEFAULT_DEPTH, role = 'system', scan = false } = body;
    if (typeof text !== 'string' || text === '') return 'text must be a non-empty string';
    if (text.length > MAX_INJECTION_LENGTH) return 'text is too long';
    if (typeof position !== 'string' || !Object.hasOwn(INJECTION_POSITIONS, position)) return `position is one of ${Object.keys(INJECTION_POSITIONS).join(', ')}`;
    if (!Number.isInteger(depth) || /** @type {number} */ (depth) < 0) return 'depth must be a non-negative integer';
    if (typeof role !== 'string' || !Object.hasOwn(INJECTION_ROLES, role)) return `role is one of ${Object.keys(INJECTION_ROLES).join(', ')}`;
    if (typeof scan !== 'boolean') return 'scan must be a boolean';
    return { value: text, position: INJECTION_POSITIONS[position], depth: /** @type {number} */ (depth), scan, role: INJECTION_ROLES[role], filter: null };
}

/**
 * @param {Record<string, unknown>} entry
 */
export function shownInjection(entry) {
    const nameOf = (/** @type {Record<string, number>} */ names, /** @type {unknown} */ value) => Object.keys(names).find(name => names[name] === value) ?? null;
    return {
        text: typeof entry.value === 'string' ? entry.value : '',
        position: nameOf(INJECTION_POSITIONS, entry.position),
        depth: typeof entry.depth === 'number' ? entry.depth : null,
        role: nameOf(INJECTION_ROLES, entry.role ?? extension_prompt_roles.SYSTEM),
        scan: entry.scan === true,
        filter: typeof entry.filter === 'string' && entry.filter.trim() !== '' ? entry.filter : null,
    };
}
