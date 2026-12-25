/* global BigInt */
import { expect } from 'bun:test';

/**
 * @param {import('../src/library-engine.js').LibraryEngine} lib
 * @returns {Promise<any[]>}
 */
export async function storedTagDefinitions(lib) {
    /** @type {any[]} */
    const tags = [];
    /** @type {string | null} */
    let cursor = null;
    for (;;) {
        const page = await lib.tags.query({ sort: 'manual', pageSize: 500, cursor });
        if (page === 'invalid-cursor') throw new Error('tags.query returned invalid-cursor');
        tags.push(...page.rows);
        if (!page.more || !page.cursor) return tags;
        cursor = page.cursor;
    }
}

/**
 * @param {import('../src/library-engine.js').LibraryEngine} lib
 * @param {string[]} ids
 * @returns {Promise<{ counts: Record<string, number>, approximate: string[] }>}
 */
export async function tagCounts(lib, ids) {
    const result = await lib.tags.query({ sort: 'manual', ids, counts: true, pageSize: Math.max(ids.length, 1), cursor: null });
    if (typeof result === 'string') throw new Error(`tags.query returned ${result}`);
    return { counts: result.counts ?? {}, approximate: result.approximate ?? [] };
}

/**
 * @param {import('../src/library-engine.js').LibraryEngine} lib
 * @returns {Promise<Record<string, number>>}
 */
export async function storedTagUsageRows(lib) {
    const ids = (await storedTagDefinitions(lib)).map(tag => tag.id);
    if (ids.length === 0) return {};
    return (await tagCounts(lib, ids)).counts;
}

/**
 * @param {import('../src/library-engine.js').LibraryEngine} lib
 * @param {string} key
 * @returns {Promise<any>} parsed NAME_STYLE_FIELD of the tag, or undefined when unset
 */
export async function storedTagNameStyle(lib, key) {
    const { NAME_STYLE_FIELD, TYPE } = await import('../src/library-codes.js');
    const [id] = await lib.ids(TYPE.tag, [key]);
    if (id === null) return undefined;
    const [entity] = await lib.entities([id], { fields: [NAME_STYLE_FIELD], lists: [] });
    const json = entity?.values.find(v => v.field === NAME_STYLE_FIELD)?.json;
    return json === undefined ? undefined : JSON.parse(json);
}

// nameStyles of a tag response to a request without a tab session.
export const EMPTY_NAME_STYLES = Object.freeze({ styles: {}, things: {} });

// `thing` of a tag row: its entity id.
export const A_THING = expect.stringMatching(/^\d+$/);

/** The characters and histories of a test, by the names it gives them. */
export class NamedThings {
    /** @type {Map<string, bigint>} */
    #ids = new Map();

    /**
     * @param {string} name
     * @param {bigint | string} id
     */
    set(name, id) {
        this.#ids.set(name, BigInt(id));
    }

    /** @param {string} name */
    has(name) {
        return this.#ids.has(name);
    }

    /** @param {string} name */
    id(name) {
        const id = this.#ids.get(name);
        if (id === undefined) throw new Error(`the test has no "${name}"`);
        return id;
    }

    /**
     * @template T
     * @param {Record<string, T>} byId
     * @returns {Record<string, T>} by name
     */
    named(byId) {
        const names = new Map([...this.#ids].map(([name, id]) => [String(id), name]));
        return Object.fromEntries(Object.entries(byId).map(([id, value]) => [names.get(id) ?? id, value]));
    }
}
