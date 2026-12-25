import fs from 'node:fs';
import path from 'node:path';

import { loadEngine } from '../../engine/load.js';
import { testTmpdir } from '../../tests/util/temp-run-root.js';
import { historyWrites, valueRecords } from '../entity-values.js';
import { FIELD, TYPE } from '../library-codes.js';
import { LibraryEngine } from '../library-engine.js';
import { entryValues, newBookRecords } from '../world-info-engine.js';

/**
 * Writes over the lorebook of that name, or makes one.
 * @param {import('../world-info-engine.js').WorldInfoEngine} books
 * @param {string} name
 * @param {Record<string, unknown>} data
 * @returns {Promise<{ book: bigint, records: number, unreachableLoops: import('../world-info-engine.js').UnreachableLoop[] }>}
 *   `records`: how many a lorebook written over took
 */
export async function writeBook(books, name, data) {
    const found = await books.find(name);
    if (found === null) return { ...await books.create(name, data), records: 0 };
    const done = await books.replace(found.id, data);
    if (done === 'missing') throw new Error(`no lorebook ${name}`);
    return { book: found.id, ...done };
}

/**
 * @param {import('../world-info-engine.js').WorldInfoEngine} books
 * @param {string} name
 * @returns {Promise<Record<string, any>>}
 */
export async function readBook(books, name) {
    const found = await books.find(name);
    const book = found && await books.read(found.id);
    if (!book) throw new Error(`no lorebook ${name}`);
    return book;
}

/**
 * An empty library, with a way to put lorebooks into it as records.
 * @param {string} prefix of its folder
 */
export async function lorebookLibrary(prefix) {
    const dir = fs.mkdtempSync(path.join(testTmpdir(), prefix));
    const lib = await LibraryEngine.open(loadEngine().binding, path.join(dir, 'store'));

    /**
     * @param {string} name
     * @param {(Record<string, any> | bigint)[]} contents entries to make, or ids of entries of other lorebooks
     * @returns {Promise<{ book: bigint, places: bigint[], entries: bigint[] }>} in the order of `contents`
     */
    async function lorebook(name, contents) {
        const book = lib.nextId++;
        /** @type {any[]} */
        const records = [
            { kind: 'jsonValue', entity: book, field: FIELD.defined, json: '' },
            ...newBookRecords(book, name),
        ];
        const stamp = await lib.stamper(null, []);
        const places = [];
        const entries = [];
        for (const [i, content] of contents.entries()) {
            const entry = typeof content === 'bigint' ? content : lib.nextId++;
            if (typeof content !== 'bigint') {
                records.push(
                    ...valueRecords(entry, null, entryValues(content), historyWrites(stamp)),
                    { kind: 'entityCreate', entity: entry, type: TYPE.entry, key: String(entry), added: 0 },
                );
            }
            const place = lib.nextId++;
            records.push(
                { kind: 'histSet', entity: place, field: '\u0001place', value: JSON.stringify({ entry: String(entry), position: (i + 1) * 1024 }), json: true, ...stamp() },
                { kind: 'entityCreate', entity: place, type: TYPE.place, key: `${book}:${i}`, added: 0 },
            );
            places.push(place);
            entries.push(entry);
        }
        await lib.store.commit(records);
        return { book, places, entries };
    }

    /**
     * @param {bigint} book
     * @returns {Promise<Map<number, bigint>>} its places by the numbers of its entries
     */
    const placesOf = async book => new Map((await lib.books.listed(book)).map(({ key, place }) => [Number(key), place]));

    return {
        lib,
        lorebook,
        placesOf,
        close: async () => {
            await lib.close();
            fs.rmSync(dir, { recursive: true, force: true });
        },
    };
}
