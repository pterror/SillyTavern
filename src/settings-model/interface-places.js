import { covers } from '../settings-cascade.js';

// A place (`PLACES` in settings-index.js) shows the settings whose resolved metadata its predicate covers, so a
// metadata statement can move a setting between places.

/**
 * @param {Readonly<Record<string, unknown>>} places predicate by place id
 * @param {readonly string[]} names all setting names
 * @param {(name: string) => Record<string, unknown>} metaOf resolved metadata
 * @returns {Record<string, string[]>} setting names by place id, in `names` order
 */
export function membersOf(places, names, metaOf) {
    return Object.fromEntries(Object.entries(places).map(([id, predicate]) => [id, names.filter(name => covers(predicate, metaOf(name)))]));
}

/**
 * Places containing a setting that one of a level's statements covers. An `on:<level>` statement covers the settings
 * of its set that the switched level covers; a level missing from `levels` covers none.
 * @param {Readonly<Record<string, readonly import('../settings-cascade.js').Statement[]>>} levels statements by level
 * @param {Readonly<Record<string, readonly string[]>>} members settings by place id (`membersOf`)
 * @param {(name: string) => Record<string, unknown>} metaOf
 * @returns {Record<string, string[]>} place ids by level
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
        // Registered before recursing so that mutual `on:` switches terminate.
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
 * @param {unknown} set
 * @param {readonly string[]} names
 * @param {(name: string) => Record<string, unknown>} metaOf
 */
export const coveredBy = (set, names, metaOf) => names.filter(name => covers(set, metaOf(name)));
