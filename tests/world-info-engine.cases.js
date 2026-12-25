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
const madeBooks = async names => Object.fromEntries(await Promise.all(names.map(async name => [name, (await books.create(name, { entries: {} })).book])));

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
                const { book } = await books.create(name, data);
                const got = json(await books.read(book));
                expect(got).toEqual(json(data));
                expect(Object.keys(got)).toEqual(Object.keys(data));
                want.push({ file_id: name, name: 'Display', extensions: data.extensions ?? {} });
            }
            expect(await books.list()).toEqual(want);
        }, 120_000);

        test('written again record only what changed', async () => {
            const data = json(makeBook(rng(9), 40));
            const { book } = await books.create('B', data);
            expect(await books.replace(book, data)).toMatchObject({ records: 0 });
            const [, second, , fourth] = Object.keys(data.entries);
            data.entries[fourth].content += ' more';
            expect(await books.replace(book, data)).toMatchObject({ records: 1 });
            data.entries[fourth].order = 777;
            delete data.entries[second];
            await books.replace(book, data);
            expect(json(await books.read(book))).toEqual(data);
            expect(await books.replace(999_999n, data)).toBe('missing');
        }, 120_000);

        test('of 12,000 entries change in one entry', async () => {
            const entries = Object.fromEntries(Array.from({ length: 12_000 }, (_, i) => [i, { uid: i, key: [`k${i}`], content: `c${i}`, displayIndex: i }]));
            const { book } = await books.create('Big', { entries });
            const place = (await books.listed(book)).find(({ key }) => key === '6000')?.place;
            const done = await books.editEntryById(book, /** @type {bigint} */ (place), entry => ({ ...entry, content: 'changed' }));
            expect(typeof done === 'object' && 'undo' in done).toBe(true);
            entries[6000].content = 'changed';
            expect(await books.replace(book, { entries })).toMatchObject({ records: 0 });
        }, 300_000);

        test('are found under a name without what file names can\'t have', async () => {
            const { book } = await books.create('a/b', { entries: {} });
            expect(await Promise.all(['ab', 'a/b', 'a b', ''].map(name => books.find(name)))).toEqual([{ id: book }, { id: book }, null, null]);
            expect(await books.nameOf(book)).toBe('ab');
        });
    });

    describe('names and links', () => {
        test('a renamed lorebook keeps its links; a deleted one names nothing until it is back', async () => {
            const { Lore, Other } = await madeBooks(['Lore', 'Other']);
            const a = await makeCharacter('a.png', 'Lore');
            expect(await books.rename(Lore, 'Lore')).toBe('ok');
            expect(await books.rename(Lore, 'Other')).toBe('ok');
            expect(await worldOf(a)).toBe('Other');
            expect(await books.rename(Lore, 'Lore 2')).toBe('ok');
            expect(await worldOf(a)).toBe('Lore 2');
            const linked = async () => (await library.query({ world: Lore, includeRows: false, includeHashes: true })).hashRows.map((/** @type {any} */ row) => row.id);
            expect(await linked()).toHaveLength(1);

            await library.extraLinks(a, 'add', [Other]);
            expect(await books.delete(Lore)).toEqual({ choosers: [] });
            expect(await books.delete(Lore)).toBe('missing');
            expect(await worldOf(a)).toBeUndefined();
            await books.create('Lore 2', { entries: {} });
            expect(await worldOf(a)).toBeUndefined();
            expect(await library.extraBookNames(a)).toEqual(['Other']);
            await books.undelete(Lore);
            expect((await library.cardWorlds([a]))[0]).toMatchObject({ book: Lore, world: 'Lore 2' });
            expect(await books.rename(999_999n, 'x')).toBe('missing');
        }, 120_000);

        test('a name from outside is the character\'s own lorebook of that name, else the one made first', async () => {
            const made = async (/** @type {string} */ name) => (await books.create(name, { entries: {} })).book;
            const [first, second, third, other] = [await made('Lore'), await made('Lore'), await made('Lore'), await made('Other')];
            expect(await books.all()).toEqual([first, second, third].map(id => ({ id, name: 'Lore' })).concat({ id: other, name: 'Other' }));
            expect(await books.find('Lore')).toEqual({ id: first });
            expect(await books.find('Lore', [other, third, second])).toEqual({ id: third });

            const mainOf = async (/** @type {bigint} */ id) => (await library.cardWorlds([id]))[0]?.book;
            const stranger = await makeCharacter('s.png', 'Lore');
            expect(await mainOf(stranger)).toBe(first);
            const a = await makeCharacter('a.png', undefined);
            await library.extraLinks(a, 'add', [second]);
            await library.writeCard(a, cardOf('Lore'));
            expect(await mainOf(a)).toBe(second);
            await library.writeCard(a, cardOf('Lore', 'B'));
            expect(await mainOf(a)).toBe(second);
            await library.extraLinks(a, 'add', [third]);
            expect(await library.extraBookNames(a)).toEqual(['Lore']);

            await books.delete(first);
            expect(await books.find('Lore')).toEqual({ id: second });
            await books.undelete(first);
            expect(await mainOf(stranger)).toBe(first);
        }, 120_000);

        test('a card\'s link to a lorebook that isn\'t there waits for one of that name', async () => {
            const mainOf = async (/** @type {bigint} */ id) => (await library.cardWorlds([id]))[0]?.book;
            const isListed = async () => (await books.all()).map(({ name }) => name);
            const [a, b] = [await makeCharacter('a.png', 'Later'), await makeCharacter('b.png', 'Later')];
            expect([await books.find('Later'), await isListed()]).toEqual([null, []]);
            expect((await library.cards([a]))[0]?.data.extensions.world).toBe('Later');
            const { book } = await books.create('Later', { entries: {} });
            expect([await mainOf(a), await mainOf(b)]).toEqual([book, book]);

            const c = await makeCharacter('c.png', 'New name');
            await books.rename(book, 'New name');
            expect([await mainOf(a), await mainOf(c)]).toEqual([book, book]);
            await books.delete(book);
            const d = await makeCharacter('d.png', 'New name');
            expect(await books.find('New name')).toBeNull();
            await books.undelete(book);
            expect([await mainOf(c), await mainOf(d), await isListed()]).toEqual([book, book, ['New name']]);
        }, 120_000);

        test('choices in the settings follow a rename and a delete', async () => {
            const made = await madeBooks(['Lore', 'Other']);
            const { Lore } = made;
            const [lore, other] = [String(Lore), String(made.Other)];
            const character = await makeCharacter('c.png', undefined);
            const user = library.nextId++;
            await library.store.commit([{ kind: 'entityCreate', entity: user, type: TYPE.user, key: 'u', added: 0 }]);
            await library.store.commit([chooseRecord(user, CHOICE.selected, [other, lore]), chooseRecord(character, CHOICE.selected, [lore])]);
            const choices = async () => [...(await readChoices(library, [user, character])).values()].map(slots => slots.get(CHOICE.selected) ?? []);
            await books.rename(Lore, 'Lore 2');
            expect(await choices()).toEqual([[other, lore], [lore]]);
            const deleted = await books.delete(Lore);
            expect(new Set(typeof deleted === 'object' ? deleted.choosers.map(c => c.owner) : [])).toEqual(new Set([user, character]));
            expect(await choices()).toEqual([[other], []]);
            const again = String((await books.create('Lore 2', { entries: {} })).book);
            expect(await choices()).toEqual([[other], []]);
            await library.store.commit([chooseRecord(user, CHOICE.selected, [other, again])]);
            await books.undelete(Lore);
            expect(await choices()).toEqual([[other, again, lore], [lore]]);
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
