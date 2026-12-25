import { TYPE } from './library-codes.js';

/** @type {Readonly<Record<number, string>>} */
const KIND_OF_TYPE = Object.freeze({ [TYPE.character]: 'avatar', [TYPE.personaImage]: 'persona' });

/**
 * @param {number} type
 * @param {string} key
 */
export function avatarRefString(type, key) {
    return `/thumbnail?type=${KIND_OF_TYPE[type]}&file=${encodeURIComponent(key)}`;
}
