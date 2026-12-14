import { TYPE } from '../library-codes.js';
import { CAPABILITY_SLOTS } from './capabilities.js';

export const PART_LISTS = Object.freeze({
    [TYPE.biasList]: Object.freeze({ 0: TYPE.biasEntry }),
});

// Stored list numbers of a user row; a retired number (4, 5) may still be stored, so numbers are never reused.
export const USER_LISTS = Object.freeze({
    regexScripts: 0, regexPresets: 1, proxies: 2, dataBank: 3, characters: 6, groups: 7,
});

export const NO_PLACEHOLDER = Object.freeze(new Set([TYPE.character, TYPE.group]));

export const REF_VALUES = Object.freeze({
    [TYPE.user]: Object.freeze({
        's:textGeneration': TYPE.connection, 's:remembered.openai': TYPE.connection, 's:remembered.textgenerationwebui': TYPE.connection,
        ...Object.fromEntries(CAPABILITY_SLOTS.map(slot => [`s:capability.${slot}`, TYPE.connection])),
        's:proxy': TYPE.proxy, 's:regexPreset': TYPE.regexPreset,
    }),
});

export const REF_ARRAYS = Object.freeze({
    [TYPE.user]: Object.freeze({
        's:sources': TYPE.connection, 's:order.serverHistory': TYPE.serverHistory,
    }),
});

export const REF_LISTS = Object.freeze({
    [TYPE.user]: Object.freeze({
        [USER_LISTS.regexScripts]: TYPE.regexScript, [USER_LISTS.regexPresets]: TYPE.regexPreset, [USER_LISTS.proxies]: TYPE.proxy,
        [USER_LISTS.dataBank]: TYPE.dataBankFile,
        [USER_LISTS.characters]: TYPE.character, [USER_LISTS.groups]: TYPE.group,
    }),
    [TYPE.regexPreset]: Object.freeze({ 0: TYPE.regexScript, 1: TYPE.regexScript, 2: TYPE.regexScript }),
});
