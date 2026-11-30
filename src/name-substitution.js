import { substituteNames as substituteNameMacros } from '../public/scripts/name-macros.js';

/**
 * Who the name macros stand for
 * @typedef {object} NameContext
 * @property {string} [name1] `{{user}}`: the persona's name
 * @property {string} [name2] `{{char}}`: the character's name
 * @property {string} [group] `{{group}}` as given, in place of the group's members
 * @property {boolean} [isGroup]
 * @property {string[]} [groupMembers] the names of the group's members, muted ones included
 */

/**
 * @param {NameContext} context
 * @returns {string} the group's members' names, or the character's in a chat with one
 */
function groupValue({ name2 = '', group, groupMembers, isGroup = false }) {
    if (typeof group === 'string') return group;
    if (!isGroup) return name2;
    return Array.isArray(groupMembers) ? groupMembers.join(', ') : '';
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
