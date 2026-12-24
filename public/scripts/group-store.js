import { EntityStore } from './entity-store.js';
import { getRequestHeaders } from './request-headers.js';

/** @type {Group[]} */
export const groups = [];
/** @type {EntityStore<Group>} */
export const groupsStore = new EntityStore(groups, g => g.id);

const READ_BATCH_SIZE = 500;

/**
 * @param {string[]} ids
 * @returns {Promise<Map<string, Group>>} without missing and damaged groups
 */
export async function readGroups(ids) {
    /** @type {Map<string, Group>} */
    const found = new Map();
    const distinct = [...new Set(ids)];
    for (let start = 0; start < distinct.length; start += READ_BATCH_SIZE) {
        const response = await fetch('/api/groups/batch', {
            method: 'POST',
            headers: getRequestHeaders(),
            body: JSON.stringify({ ids: distinct.slice(start, start + READ_BATCH_SIZE) }),
        });
        if (!response.ok) throw new Error(`/api/groups/batch responded ${response.status}`);
        for (const group of await response.json()) if (!group.damaged) found.set(String(group.id), group);
    }
    return found;
}

/**
 * @param {string[]} ids
 * @param {(group: Group) => Group} take
 * @returns {Promise<Map<string, Group>>}
 */
async function cachedOrFetched(ids, take) {
    /** @type {Map<string, Group>} */
    const found = new Map();
    const missing = [];
    for (const id of ids) {
        const group = groupsStore.get(id);
        if (group) found.set(id, group);
        else missing.push(id);
    }
    if (missing.length === 0) return found;
    for (const [id, group] of await readGroups(missing)) found.set(id, take(group));
    return found;
}

/**
 * @param {string[]} ids
 * @returns {Promise<Map<string, Group>>} Existing groups among `ids`; fetched ones are added to `groupsStore`.
 */
export function getGroups(ids) {
    return cachedOrFetched(ids, cacheGroup);
}

/**
 * @param {string[]} ids
 * @returns {Promise<Map<string, Group>>} Existing groups among `ids`; fetched ones are not cached.
 */
export function getGroupRows(ids) {
    return cachedOrFetched(ids, group => group);
}

/**
 * @param {Group} group Full group object from the server.
 * @returns {Group} The cached instance if one exists, else `group`.
 */
export function cacheGroup(group) {
    const cachedGroup = groupsStore.get(group.id);
    if (cachedGroup) return cachedGroup;
    groupsStore.create(group);
    return group;
}

/**
 * @param {string} name
 * @returns {Promise<string|null>} Group id, or null if no group has `name`.
 */
export async function findGroupByName(name) {
    const response = await fetch('/api/characters/find', {
        method: 'POST',
        headers: getRequestHeaders(),
        body: JSON.stringify({ type: 'group', name }),
    });
    if (!response.ok) throw new Error(`/api/characters/find responded ${response.status}`);
    const { ids } = await response.json();
    return Array.isArray(ids) && typeof ids[0] === 'string' ? ids[0] : null;
}

/** @type {Set<() => Iterable<string|null|undefined>>} */
const cachedGroupRetainers = new Set();

/**
 * Registers `keeper`; `releaseUnshownGroups` evicts every cached group no keeper returns.
 * @param {() => Iterable<string|null|undefined>} keeper Returns ids of the groups currently shown.
 * @returns {() => void} Unregisters `keeper`.
 */
export function retainCachedGroups(keeper) {
    cachedGroupRetainers.add(keeper);
    return () => cachedGroupRetainers.delete(keeper);
}

const RELEASE_DELAY_MS = 2000;
let releaseTimer;

export function releaseUnshownGroupsSoon() {
    clearTimeout(releaseTimer);
    releaseTimer = setTimeout(releaseUnshownGroups, RELEASE_DELAY_MS);
}

function releaseUnshownGroups() {
    const keep = new Set();
    try {
        for (const keeper of cachedGroupRetainers) {
            for (const id of keeper()) {
                if (typeof id === 'string') keep.add(id);
            }
        }
    } catch (error) {
        console.error('releaseUnshownGroups: a keeper threw, retrying:', error);
        releaseUnshownGroupsSoon();
        return;
    }
    const unshown = groups.map(group => group.id).filter(id => !keep.has(id));
    for (const id of unshown) groupsStore.remove(id);
}

groupsStore.onChange((change) => {
    if (change.op === 'created') releaseUnshownGroupsSoon();
});
