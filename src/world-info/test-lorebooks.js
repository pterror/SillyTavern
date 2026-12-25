import fs from 'node:fs';
import path from 'node:path';

import { loadEngine } from '../../engine/load.js';
import { testTmpdir } from '../../tests/util/temp-run-root.js';
import { historyWrites, valueRecords } from '../entity-values.js';
import { FIELD, TYPE } from '../library-codes.js';
import { LibraryEngine } from '../library-engine.js';
import { entryValues } from '../world-info-engine.js';

/**
 * An empty library, with a way to put lorebooks into it as records.
 * @param {string} prefix of its folder
 */
export async function lorebookLibrary(prefix) {
    const dir = fs.mkdtempSync(path.join(testTmpdir(), prefix));
    const lib = await LibraryEngine.open(loadEngine().binding, path.join(dir, 'store'));

    /**
     * @param {string} key
     * @param {(Record<string, any> | bigint)[]} contents entries to make, or ids of entries of other lorebooks
     * @returns {Promise<{ book: bigint, places: bigint[], entries: bigint[] }>} in the order of `contents`
     */
    async function lorebook(key, contents) {
        const book = lib.nextId++;
        /** @type {any[]} */
        const records = [
            { kind: 'jsonValue', entity: book, field: FIELD.defined, json: '' },
            { kind: 'entityCreate', entity: book, type: TYPE.book, key, added: 0 },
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
