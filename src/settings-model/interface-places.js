import { covers } from '../settings-cascade.js';

// The places of the interface (`PLACES` of settings-index.js): each shows the settings its predicate covers, by their
// metadata as it resolves, so a statement of metadata moves a setting into a place or out of it.

/**
 * The settings each place covers, in the order of `names`.
 * @param {Readonly<Record<string, unknown>>} places each place's predicate, by its id
 * @param {readonly string[]} names every setting's
 * @param {(name: string) => Record<string, unknown>} metaOf a setting's metadata as it resolves
 * @returns {Record<string, string[]>}
 */
export function membersOf(places, names, metaOf) {
    return Object.fromEntries(Object.entries(places).map(([id, predicate]) => [id, names.filter(name => covers(predicate, metaOf(name)))]));
}

/**
 * The places each level touches: those with a setting one of the level's statements is about. A statement switching a
 * level on (`on:<level>`) is about the settings of its set that the level it switches is about, none for a level not
 * given.
 * @param {Readonly<Record<string, readonly import('../settings-cascade.js').Statement[]>>} levels each level's statements
 * @param {Readonly<Record<string, readonly string[]>>} members each place's settings (`membersOf`)
 * @param {(name: string) => Record<string, unknown>} metaOf
 * @returns {Record<string, string[]>} by level, the places' ids
 */
export function touchedBy(levels, members, metaOf) {
    const shown = [...new Set(Object.values(members).flat())];
    /** @type {Map<string, Set<string>>} */
    const abouts = new Map();
    /**
     * @param {string} level
     * @returns {Set<string>}
     */
    const aboutOf = level => {
        const known = abouts.get(level);
        if (known) return known;
        const about = new Set();
        // Set before the statements are read, so that levels switching each other on end.
        abouts.set(level, about);
        for (const statement of levels[level] ?? []) {
            const switched = typeof statement.aspect === 'string' && statement.aspect.startsWith('on:') ? aboutOf(statement.aspect.slice(3)) : null;
            for (const name of shown) if (!about.has(name) && (!switched || switched.has(name)) && covers(statement.set, metaOf(name))) about.add(name);
        }
        return about;
    };
    return Object.fromEntries(Object.keys(levels).map(level => {
        const about = aboutOf(level);
        return [level, Object.keys(members).filter(id => members[id].some(name => about.has(name)))];
    }));
}

/**
 * The settings a set covers, of those given.
 * @param {unknown} set
 * @param {readonly string[]} names
 * @param {(name: string) => Record<string, unknown>} metaOf
 */
export const coveredBy = (set, names, metaOf) => names.filter(name => covers(set, metaOf(name)));
