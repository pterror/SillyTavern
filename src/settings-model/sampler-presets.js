import { TYPE } from '../library-codes.js';
import { draft, keyedPart, partRecord } from './entity-draft.js';

/** @typedef {import('./entity-draft.js').EntityDraft} EntityDraft */

/**
 * @param {unknown[]} entries
 * @param {string} holder
 * @param {string[]} warnings
 */
function biasParts(entries, holder, warnings) {
    const seen = new Set();
    return entries.map((entry, index) => keyedPart(TYPE.biasEntry, holder, /** @type {any} */ (entry), { idField: 'id', index, seen, warnings, what: 'logit bias entry' }));
}

/**
 * @param {EntityDraft[]} parts
 * @param {string} holder
 * @returns {Record<string, unknown>[]}
 */
function biasEntries(parts, holder) {
    return parts.map(part => partRecord(part, holder, 'id'));
}

/**
 * @param {string} name
 * @param {Record<string, any>[]} entries
 * @returns {{ list: EntityDraft, warnings: string[] }}
 */
export function biasListFromUpstream(name, entries) {
    /** @type {string[]} */
    const warnings = [];
    const parts = biasParts(Array.isArray(entries) ? entries : [], name, warnings);
    return { list: draft(TYPE.biasList, name, {}, parts.length ? { 0: parts } : undefined), warnings };
}

/**
 * @param {EntityDraft} list
 * @returns {Record<string, unknown>[]}
 */
export function biasListToUpstream(list) {
    return biasEntries(/** @type {EntityDraft[]} */ (list.lists?.[0] ?? []), list.key);
}
