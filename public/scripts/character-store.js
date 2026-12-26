import { EntityStore } from './entity-store.js';

/** @type {Character[]} */
export let characters = [];
/** By id. */
export const charactersStore = new EntityStore(characters, c => c.id);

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
    /** @type {Set<string>} */
    const keep = new Set();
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
