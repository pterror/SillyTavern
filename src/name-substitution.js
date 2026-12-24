import { substituteNames as substituteNameMacros } from '../public/scripts/name-macros.js';

/**
 * Values for the name macros.
 * @typedef {object} NameContext
 * @property {string} [name1] `{{user}}`: persona name
 * @property {string} [name2] `{{char}}`: character name
 * @property {string} [group] `{{group}}` override; replaces the joined member names
 * @property {boolean} [severalPresent]
 * @property {string[]} [presentNames] member names, muted members included
 */

/**
 * @param {NameContext} context
 * @returns {string} `{{group}}`: member names joined, or `name2` outside a group
 */
function groupValue({ name2 = '', group, presentNames, severalPresent = false }) {
    if (typeof group === 'string') return group;
    if (!severalPresent) return name2;
    return Array.isArray(presentNames) ? presentNames.join(', ') : '';
}

/**
 * @param {string} content
 * @param {NameContext} [context]
 * @returns {string}
 */
export function substituteNames(content, context = {}) {
    if (!content) return '';
    if (typeof content !== 'string') content = String(content);
    return substituteNameMacros(content, { user: context.name1 ?? '', char: context.name2 ?? '', group: groupValue(context) });
}

/**
 * @param {string} value
 * @param {NameContext} [context]
 * @returns {string}
 */
export function baseChatReplace(value, context = {}) {
    if (typeof value !== 'string' || value.length === 0) return value;
    return substituteNames(value, context).replace(/\r/g, '');
}
