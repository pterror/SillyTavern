import { charactersStore } from './character-store.js';

/** @type {string?} */
export let active_character = '';

/** @type {string?} */
export let active_group = '';

export const default_user_name = 'User';

export let name1 = default_user_name;

/**
 * @param {string} value
 */
export function setName1Raw(value) {
    name1 = value;
}

/**
 * @param {string | undefined} id
 */
export function setActiveCharacter(id) {
    active_character = id && charactersStore.has(id) ? id : undefined;
    if (active_character) active_group = null;
}

export function setActiveCharacterAndGroupFromSettings(character, group) {
    active_character = character;
    active_group = group;
}
