import { describe, test, expect, beforeEach, afterEach } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';
import { testTmpdir } from './util/temp-run-root.js';
import { testEngine } from './util/test-engines.js';
import { LibraryEngine } from '../src/library-engine.js';
import { TYPE } from '../src/library-codes.js';
import { characterLinks, linkList, linkListRecords, storedLinks } from '../src/character-links.js';
import { CHOICE, chooseRecord, readChoices } from '../src/settings-model/book-choices.js';

/** @type {string} */
let dir;
/** @type {LibraryEngine} */
let library;
/** @type {import('../src/world-info-engine.js').WorldInfoEngine} */
let books;

beforeEach(async () => {
    dir = fs.mkdtempSync(path.join(testTmpdir(), 'st-world-info-engine-test-'));
    library = await LibraryEngine.open(testEngine(), path.join(dir, 'store'));
    books = library.books;
});

afterEach(async () => {
    await library.close();
    fs.rmSync(dir, { recursive: true, force: true });
});

function rng(seed) {
    let s = seed >>> 0;
    return () => {
        s = (s + 0x6d2b79f5) | 0;
        let t = Math.imul(s ^ (s >>> 15), 1 | s);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

const WORDS = ['dragon', 'castle', 'Émile', 'the', 'quiet', '😀', 'knight', 'a\u{1F600}b', ''];

function makeEntry(r, uid) {
    const pick = (/** @type {any[]} */ list) => list[Math.floor(r() * list.length)];
    const words = (/** @type {number} */ n) => Array.from({ length: n }, () => pick(WORDS)).join(' ');
    /** @type {Record<string, unknown>} */
    const e = {
        uid,
        key: r() < 0.8 ? [words(1), words(2)] : [],
        keysecondary: r() < 0.3 ? [words(1)] : [],
        comment: words(Math.floor(r() * 4)),
        content: words(5 + Math.floor(r() * 40)),
        constant: r() < 0.2,
        selective: r() < 0.5,
        order: Math.floor(r() * 200),
        position: Math.floor(r() * 5),
        disable: false,
        scanDepth: r() < 0.5 ? null : 2,
    };
    if (r() < 0.8) e.displayIndex = Math.floor(r() * 50);
    if (r() < 0.2) e.characterFilter = { isExclude: false, names: [words(1)], tags: [] };
    if (r() < 0.2) e.extensions = { custom: { a: 1 } };
    if (r() < 0.15) e.someExtensionKey = { nested: [1, 'two'] };
    return e;
}

function makeBook(r, n) {
    /** @type {Record<string, any>} */
    const entries = {};
    for (let i = 0; i < n; i++) {
        const uid = i * (r() < 0.3 ? 3 : 1);
        entries[uid] = makeEntry(r, uid);
    }
    return r() < 0.5 ? { entries, name: 'Display' } : { name: 'Display', extensions: { x: 1 }, entries };
}

const json = (/** @type {any} */ v) => JSON.parse(JSON.stringify(v));

/** @param {string[]} names */
const madeBooks = async names => Object.fromEntries(await Promise.all(names.map(async name => [name, (await books.write(name, { entries: {} })).book])));

const cardOf = (/** @type {string | undefined} */ world, name = 'A') => JSON.stringify({ spec: 'chara_card_v2', spec_version: '2.0', data: { name, extensions: world === undefined ? {} : { world } } });
const makeCharacter = async (/** @type {string} */ avatar, /** @type {string | undefined} */ world) => (await library.writeCard({ avatar }, cardOf(world))).id;
const worldOf = async (/** @type {bigint} */ id) => (await library.cardWorlds([id]))[0]?.world;

/** Registers the WorldInfoEngine tests. */
export function worldInfoEngineTests() {
    describe('files', () => {
        test('are read and listed as they were written', async () => {
            const r = rng(5);
            const want = [];
            for (let b = 0; b < 8; b++) {
                const name = `Book ${b}`;
                const data = makeBook(r, 3 + Math.floor(r() * 25));
                await books.write(name, data);
                const got = json(await books.read(name));
                expect(got).toEqual(json(data));
                expect(Object.keys(got)).toEqual(Object.keys(data));
                want.push({ file_id: name, name: 'Display', extensions: data.extensions ?? {} });
            }
            expect(await books.list()).toEqual(want);
        }, 120_000);

        test('written again record only what changed', async () => {
            const data = json(makeBook(rng(9), 40));
            await books.write('B', data);
            expect((await books.write('B', data)).records).toBe(0);
            const [, second, , fourth] = Object.keys(data.entries);
            data.entries[fourth].content += ' more';
            expect((await books.write('B', data)).records).toBe(1);
            data.entries[fourth].order = 777;
            delete data.entries[second];
            await books.write('B', data);
            expect(json(await books.read('B'))).toEqual(data);
        }, 120_000);

        test('of 12,000 entries change in one entry', async () => {
            const entries = Object.fromEntries(Array.from({ length: 12_000 }, (_, i) => [i, { uid: i, key: [`k${i}`], content: `c${i}`, displayIndex: i }]));
            const { book } = await books.write('Big', { entries });
            const place = (await books.listed(book)).find(({ key }) => key === '6000')?.place;
            const done = await books.editEntryById(book, /** @type {bigint} */ (place), entry => ({ ...entry, content: 'changed' }));
            expect(typeof done === 'object' && 'undo' in done).toBe(true);
            entries[6000].content = 'changed';
            expect((await books.write('Big', { entries })).records).toBe(0);
        }, 300_000);

        test('are found under a name without what file names can\'t have', async () => {
            await books.write('a/b', { entries: {} });
            expect(await books.exists('ab')).toBe(true);
            expect(await books.read('a/b')).toEqual({ entries: {} });
        });
    });

    describe('names and links', () => {
        test('a renamed lorebook keeps its links; a deleted one names nothing until it is back', async () => {
            const { Lore, Other } = await madeBooks(['Lore', 'Other']);
            const a = await makeCharacter('a.png', 'Lore');
            expect(await books.rename('Lore', 'Other')).toBe('taken');
            expect(await books.rename('Lore', 'Lore')).toBe('ok');
            expect(await books.rename('Lore', 'Lore 2')).toBe('ok');
            expect(await worldOf(a)).toBe('Lore 2');
            const linked = async () => (await library.query({ world: Lore, includeRows: false, includeHashes: true })).hashRows.map((/** @type {any} */ row) => row.id);
            expect(await linked()).toHaveLength(1);

            await library.extraLinks(a, 'add', [Other]);
            expect(await books.delete(Lore)).toEqual({ choosers: [] });
            expect(await books.delete(Lore)).toBe('missing');
            expect(await worldOf(a)).toBeUndefined();
            await books.write('Lore 2', { entries: {} });
            expect(await worldOf(a)).toBeUndefined();
            expect(await library.extraBookNames(a)).toEqual(['Other']);
            await books.undelete(Lore);
            expect(await worldOf(a)).toBe('Lore 2 (1)');
        }, 120_000);

        test('choices in the settings follow a rename and a delete', async () => {
            const { Lore } = await madeBooks(['Lore', 'Other']);
            const character = await makeCharacter('c.png', undefined);
            const user = library.nextId++;
            await library.store.commit([{ kind: 'entityCreate', entity: user, type: TYPE.user, key: 'u', added: 0 }]);
            await library.store.commit([chooseRecord(user, CHOICE.selected, ['Other', 'Lore']), chooseRecord(character, CHOICE.selected, ['Lore'])]);
            const choices = async () => [...(await readChoices(library, [user, character])).values()].map(slots => slots.get(CHOICE.selected) ?? []);
            await books.rename('Lore', 'Lore 2');
            expect(await choices()).toEqual([['Other', 'Lore 2'], ['Lore 2']]);
            const deleted = await books.delete(Lore);
            expect(new Set(typeof deleted === 'object' ? deleted.choosers.map(c => c.owner) : [])).toEqual(new Set([user, character]));
            expect(await choices()).toEqual([['Other'], []]);
            await books.write('Lore 2', { entries: {} });
            expect(await choices()).toEqual([['Other'], []]);
            await library.store.commit([chooseRecord(user, CHOICE.selected, ['Other', 'Lore 2'])]);
            await books.undelete(Lore);
            expect(await choices()).toEqual([['Other', 'Lore 2', 'Lore 2 (1)'], ['Lore 2 (1)']]);
        }, 120_000);

        test('a character\'s other lorebooks are added, removed and put in order beside its main one', async () => {
            const { A, B, C, D } = await madeBooks(['A', 'B', 'C', 'D']);
            const a = await makeCharacter('a.png', 'A');
            expect(await library.extraLinks(a, 'add', [B, C, B, A])).toEqual([B, C]);
            expect(await library.charLore()).toEqual([{ name: 'a', extraBooks: ['B', 'C'] }]);
            expect(await library.extraLinks(a, 'set', [D, B])).toEqual([D, B]);
            expect(await library.extraLinks(a, 'remove', [D])).toEqual([B]);
            expect(await library.extraLinks(a, 'set', [D, C, B])).toEqual([D, C, B]);
            await library.writeCard(a, cardOf('C'));
            expect([await worldOf(a), await library.extraBookNames(a)]).toEqual(['C', ['D', 'B']]);
            await library.writeCard(a, cardOf(undefined));
            expect([await worldOf(a), await library.extraBookNames(a)]).toEqual([undefined, ['D', 'B']]);
            expect(await library.extraLinks(a, 'remove', [D, B])).toEqual([]);
            expect(await library.charLore()).toEqual([]);
            expect(await library.extraLinks(999_999n, 'add', [C])).toBeNull();

            await library.extraLinks(a, 'add', [C]);
            expect(await library.charLoreDiffers([{ name: 'a', extraBooks: ['C'] }])).toBe(false);
            expect(await library.charLoreDiffers([{ name: 'a', extraBooks: ['X'] }])).toBe(true);
            expect(await library.charLoreDiffers([{ name: 'nobody', extraBooks: [] }])).toBe(true);
        }, 120_000);

        test('any list of links can be reached from any other, with a main one or without', async () => {
            const ids = Object.values(await madeBooks(['A', 'B', 'C', 'D', 'E']));
            const a = await makeCharacter('a.png', undefined);
            const next = rng(11);
            for (let round = 0; round < 60; round++) {
                const picked = ids.filter(() => next() < 0.6).sort(() => next() - 0.5);
                const main = next() < 0.5 ? null : picked[0] ?? null;
                const extras = main === null ? picked : picked.slice(1);
                const records = linkListRecords(a, characterLinks(await library.character(a)).items, linkList(main, extras));
                if (records.length > 0) await library.store.commit(records);
                const after = await library.character(a);
                expect(characterLinks(after)).toMatchObject({ main, extras });
                expect(storedLinks(after).map(link => link.book)).toEqual(main === null ? extras : [main, ...extras]);
                expect(after?.link?.book ?? null).toBe(main);
            }
        }, 120_000);
    });
}
