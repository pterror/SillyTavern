import { EntityStore } from './entity-store.js';
import { groupsStore } from './group-store.js';

/** @type {Character[]} */
export let characters = [];
/** By id. */
export const charactersStore = new EntityStore(characters, c => c.id);

/** The selected character's id, despite its name. */
export let this_avatar;

/** @type {string|null} */
let openGroupId = null;

/**
 * @returns {string[]}
 */
function openCharacters() {
    const group = openGroupId !== null ? groupsStore.get(openGroupId) : undefined;
    const ids = Array.isArray(group?.members) ? [...group.members] : [];
    if (this_avatar !== undefined) ids.push(this_avatar);
    return ids;
}

/**
 * @param {string|null|undefined} groupId
 */
export function setOpenGroupId(groupId) {
    openGroupId = groupId === null || groupId === undefined ? null : String(groupId);
    scheduleRelease();
}

/** @type {Set<() => Iterable<string>>} */
const cachedCharacterRetainers = new Set();

/**
 * @param {() => Iterable<string>} keeper
 * @returns {() => void}
 */
export function retainCachedCharacters(keeper) {
    cachedCharacterRetainers.add(keeper);
    return () => cachedCharacterRetainers.delete(keeper);
}

const RELEASE_DELAY_MS = 2000;
let releaseTimer;

function scheduleRelease() {
    clearTimeout(releaseTimer);
    releaseTimer = setTimeout(releaseUnneededCharacters, RELEASE_DELAY_MS);
}

function releaseUnneededCharacters() {
    const keep = new Set(openCharacters());
    try {
        for (const keeper of cachedCharacterRetainers) {
            for (const id of keeper()) keep.add(id);
        }
    } catch (error) {
        console.error('releaseUnneededCharacters: retainer threw, retrying:', error);
        scheduleRelease();
        return;
    }
    const unneeded = characters.map(character => character.id).filter(id => !keep.has(id));
    for (const id of unneeded) charactersStore.remove(id);
}

groupsStore.onChange(scheduleRelease);
charactersStore.onChange((change) => {
    if (change.op === 'created' || change.op === 'reset') scheduleRelease();
});

/**
 * @param {Character} character
 * @returns {Character}
 */
export function cacheCharacter(character) {
    const cachedCharacter = charactersStore.get(character.id);
    if (cachedCharacter) return cachedCharacter;
    if (character.shallow === true) {
        throw new TypeError(`cacheCharacter: ${character.id} is shallow; only full characters can be cached`);
    }
    charactersStore.create(character);
    return character;
}

/**
 * @param {string|object|undefined} value
 */
export function setCharacterId(value) {
    switch (typeof value) {
        case 'string':
            this_avatar = charactersStore.has(value) ? value : undefined;
            break;
        case 'object': {
            const id = value?.id;
            if (typeof id === 'string' && id !== '') cacheCharacter(value);
            this_avatar = (id !== undefined && charactersStore.has(id)) ? id : undefined;
            break;
        }
        case 'undefined':
            this_avatar = undefined;
            break;
        default:
            console.error('Invalid character ID type:', value);
            break;
    }
    scheduleRelease();
}
