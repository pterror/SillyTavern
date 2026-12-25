/* global BigInt */
import { describe, test, expect, beforeAll, beforeEach, afterEach } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';

import { oldStoreOracle } from './util/old-store-oracle.js';
import { writeHistory } from './converted-user.fixture.js';
import { LIST_CREATOR_NOTES_CHARS } from '../public/scripts/hash-utils.js';
import { testTmpdir } from './util/temp-run-root.js';
import { wellFormed } from '../src/well-formed.js';

/** @type {any} */
let metadataDb;
/** @type {Awaited<ReturnType<typeof oldStoreOracle>>} */
let oracle;
/** @type {typeof import('../src/library-engine.js')} */
let lib;
/** @type {typeof import('../src/character-card-storage.js')} */
let storage;
/** @type {typeof import('../src/character-card-normalize.js')} */
let storageNormalize;
/** @type {any} */
let engine;
/** @type {import('../src/users.js').UserDirectoryList} */
let directories;
/** @type {import('../src/library-engine.js').LibraryEngine} */
let library;

beforeAll(async () => {
    oracle = await oldStoreOracle('library-engine', 'character-metadata-db.js', () => directories);
    metadataDb = oracle.store;
    lib = await import('../src/library-engine.js');
    storage = await import('../src/character-card-storage.js');
    storageNormalize = await import('../src/character-card-normalize.js');
    engine = (await import('../engine/load.js')).loadEngine().binding;
});

beforeEach(async () => {
    const tempDir = fs.mkdtempSync(path.join(testTmpdir(), 'st-library-engine-test-'));
    directories = {
        root: tempDir,
        characters: path.join(tempDir, 'characters'),
        chats: path.join(tempDir, 'chats'),
        groups: path.join(tempDir, 'groups'),
        groupChats: path.join(tempDir, 'groupChats'),
    };
    for (const dir of [directories.characters, directories.chats, directories.groups, directories.groupChats]) {
        fs.mkdirSync(dir, { recursive: true });
    }
    library = await lib.LibraryEngine.open(engine, path.join(tempDir, 'store'));
});

afterEach(async () => {
    oracle.end();
    await library.close();
    metadataDb.disposeMetadataStores();
    fs.rmSync(directories.root, { recursive: true, force: true });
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

const NAMES = ['Ana', 'bob', 'Émile', 'zed', 'ana', 'Ölaf', 'carl', 'Σίσυφος', ''];
const DATES = ['2024-07-12@01h31m37s123ms', 'March 7, 2023', 'not a date', 1_700_000_000_000, '', undefined, '2021-01-01T00:00:00Z'];
const TAG_IDS = ['t-red', 't-blue', 't-green'];

function makeCard(r, i) {
    const pick = (/** @type {any[]} */ list) => list[Math.floor(r() * list.length)];
    const name = pick(NAMES);
    const description = Array.from({ length: 5 + Math.floor(r() * 30) }, () => pick(['the', 'dragon', 'quiet', 'knight', '😀', 'é'])).join(' ');
    const createDate = pick(DATES);
    if (r() < 0.25) {
        return { name, description, personality: 'p', first_mes: 'hi', mes_example: '', scenario: '', tags: r() < 0.5 ? 'a, b' : ['x'], ...(createDate === undefined ? {} : { create_date: createDate }), creatorcomment: 'note' };
    }
    const data = {
        name,
        description,
        personality: '',
        scenario: 's',
        first_mes: 'Hello',
        mes_example: '',
        creator_notes: 'cn',
        system_prompt: '',
        post_history_instructions: '',
        alternate_greetings: Array.from({ length: Math.floor(r() * 4) }, (_, k) => `alt ${k} ${i}`),
        tags: r() < 0.5 ? ['card-tag', `t${i % 3}`] : [],
        creator: r() < 0.5 ? 'someone' : '',
        character_version: '1.0',
        extensions: { talkativeness: '0.5', world: r() < 0.4 ? 'lore' : r() < 0.15 ? 'a/b lore' : '', depth_prompt: { depth: 4, prompt: 'x' }, ...(r() < 0.3 ? { fav: false } : {}) },
        ...(r() < 0.2 ? { group_only_greetings: ['only'] } : {}),
        ...(r() < 0.2 ? { creation_date: 1700000000 + i } : {}),
    };
    return {
        spec: 'chara_card_v2',
        spec_version: '2.0',
        name,
        description,
        data,
        ...(createDate === undefined ? {} : { create_date: createDate }),
        ...(r() < 0.2 ? { unknown_top: { a: [1, 2] } } : {}),
    };
}

const idOf = async (/** @type {string} */ avatar) => (await library.ids(lib.TYPE.character, [avatar]))[0];

/**
 * @param {string} avatar a new character's, or the one to write again
 * @param {string} json
 * @param {object} [options]
 */
const write = async (avatar, json, options) => library.writeCard(await idOf(avatar) ?? { avatar }, json, options);

async function writeBoth(entries) {
    for (const { avatar, card, fav, tags, added } of entries) {
        const json = JSON.stringify(card);
        await metadataDb.upsertCharacterFromWrite(directories, avatar, json);
        await metadataDb.setCharacterDateAdded(directories, avatar, added);
        await metadataDb.setCharacterFav(directories, avatar, fav);
        const { id } = await write(avatar, json, { dateAdded: added, fav });
        for (const t of tags) {
            await metadataDb.assignEntityTag(directories, avatar, t);
            await library.tags.assign(id, t);
        }
    }
}

async function setUpTags() {
    for (const id of TAG_IDS) {
        await metadataDb.createTagDefinition(directories, { id, name: id });
        await library.tags.create({ id, name: id });
    }
}

function library50(seed = 1) {
    const r = rng(seed);
    return Array.from({ length: 50 }, (_, i) => ({
        avatar: `char-${String(i).padStart(3, '0')}-${String(Math.floor(r() * 1000)).padStart(3, '0')}.png`,
        card: makeCard(r, i),
        fav: r() < 0.3,
        tags: TAG_IDS.filter(() => r() < 0.35),
        added: 1_000_000 + Math.floor(r() * 40) * 1000,
    }));
}

/**
 * @param {Record<string, any>} row
 * @param {Record<string, any>} card
 */
function withoutNotesPrefix(row, card) {
    const { creator_notes: notes, ...data } = row.data;
    const whole = String(card.spec === undefined ? card.creatorcomment ?? '' : card.data?.creator_notes ?? '');
    expect(whole.startsWith(notes)).toBe(true);
    expect(Array.from(notes).length).toBeLessThanOrEqual(LIST_CREATOR_NOTES_CHARS);
    return { ...row, data };
}

const QUERIES = [
    {},
    { fav: true },
    { tags: { include: ['t-red'] } },
    { tags: { include: ['t-red', 't-blue'] } },
    { tags: { include: ['t-red', 't-green'], mode: 'or' } },
    { tags: { exclude: ['t-blue'] } },
    { world: 'lore' },
    { ranges: { data_size: { min: 50, max: 150 } } },
    { ranges: { create_date: { min: 1_600_000_000_000 } } },
    { ids: ['nobody.png'] },
];
const SORTS = [
    ['name', 'asc'], ['name', 'desc'], ['create_date', 'desc'], ['create_date', 'asc'], ['date_added', 'asc'],
    ['date_added', 'desc'], ['data_size', 'desc'], ['data_size', 'asc'], ['fav', 'desc'], ['fav', 'asc'],
    ['chat_size', 'desc'], ['date_last_chat', 'desc'],
];

/**
 * Renames include{Rows,Total,Hashes,Hidden} to the old store's want* names.
 * @param {Record<string, unknown>} params
 */
const oldStoreParams = (params) => Object.fromEntries(Object.entries(params).map(([key, value]) => [key.replace(/^include(Rows|Total|Hashes|Hidden)$/, 'want$1'), value]));

async function bothPages(filter, sortField, sortOrder) {
    const read = async (/** @type {(p: any) => Promise<any>} */ query) => {
        const ids = [];
        let cursor;
        let total;
        let approx;
        for (let page = 0; page < 20; page++) {
            const r = await query({ ...filter, sortField, sortOrder, seed: 9, limit: 7, offset: cursor ? 0 : ids.length, cursor, includeTotal: page === 0 });
            if (page === 0) {
                total = r.total;
                approx = r.approxTotal;
            }
            ids.push(...r.rows.map(row => row.id));
            if (r.rows.length < 7) break;
            cursor = r.cursor;
        }
        return { ids, total, approx };
    };
    const old = await read(p => metadataDb.queryEntities(directories, oldStoreParams(p)));
    const byId = { ...filter, ...(filter.ids ? { ids: await library.ids(lib.TYPE.character, filter.ids).then(ids => ids.map(id => id ?? 0n)) } : {}), ...(filter.world ? { world: await library.books.placeholder(filter.world) } : {}) };
    const eng = await read(p => library.query({ ...p, ...byId }));
    eng.ids = await library.avatars(eng.ids.map(BigInt));
    return { old, eng };
}

describe('LibraryEngine', () => {
    test('cards() matches the old store and an unchanged writeCard writes no records', async () => {
        oracle.begin('LibraryEngine cards() matches the old store and an unchanged writeCard writes no records');
        await setUpTags();
        const entries = library50();
        await writeBoth(entries);
        const cards = await library.cards(await library.ids(lib.TYPE.character, entries.map(e => e.avatar)));
        for (const [i, { avatar, card, fav }] of entries.entries()) {
            const old = JSON.parse(/** @type {string} */ (await metadataDb.getCharacterCardJson(directories, avatar)));
            expect(storage.canonicalCardHash(cards[i])).toBe(storage.canonicalCardHash(old));
            expect(storage.canonicalCardHash(cards[i])).toBe(storage.canonicalCardHash(storage.cardWithStoredFav(card, fav)));
            const again = await write(avatar, JSON.stringify(card));
            expect(again.records).toBe(0);
        }
    });

    test('listRows matches the old store\'s getShallowByIds', async () => {
        oracle.begin('LibraryEngine listRows matches the old store\'s getShallowByIds');
        await setUpTags();
        const entries = library50(2);
        await writeBoth(entries);
        const avatars = entries.map(e => e.avatar);
        const old = await metadataDb.getShallowByIds(directories, avatars);
        const ents = await library.entities(await library.ids(lib.TYPE.character, avatars));
        const rows = await library.characterRows(/** @type {any[]} */ (ents));
        for (const [i, avatar] of avatars.entries()) {
            const { id, lists, thumbnail, ...row } = rows[i];
            expect([id, lists, thumbnail]).toEqual([String(await idOf(avatar)), ['characters'], null]);
            expect(withoutNotesPrefix(row, entries[i].card)).toEqual(old[avatar]);
        }
        const narrow = await library.entities(ents.map(e => e?.id ?? null), lib.listRowValues());
        expect(narrow.map(e => e?.hashes)).toEqual(ents.map(e => e?.hashes));
        expect(await library.characterRows(/** @type {any[]} */ (narrow))).toEqual(await library.characterRows(/** @type {any[]} */ (ents)));
    });

    test('query pages and totals through cursors match the old store', async () => {
        oracle.begin('LibraryEngine query pages and totals through cursors match the old store');
        await setUpTags();
        await writeBoth(library50(3));
        for (const filter of QUERIES) {
            for (const [field, order] of SORTS) {
                const { old, eng } = await bothPages(filter, field, order);
                expect({ filter, field, order, ids: eng.ids }).toEqual({ filter, field, order, ids: old.ids });
                const exact = !old.approx && !eng.approx;
                expect(exact ? eng.total : null).toBe(exact ? old.total : null);
                expect(eng.approx || eng.total === eng.ids.length).toBe(true);
            }
            const { old, eng } = await bothPages(filter, 'random', 'asc');
            expect([...eng.ids].sort()).toEqual([...old.ids].sort());
        }
    });

    test('writeCard of edited cards reads back as the old store', async () => {
        oracle.begin('LibraryEngine writeCard of edited cards reads back as the old store');
        await setUpTags();
        const entries = library50(4).filter(e => e.card.spec);
        await writeBoth(entries);
        const r = rng(99);
        for (const e of entries) {
            const card = structuredClone(e.card);
            const kind = Math.floor(r() * 4);
            if (kind === 0) card.data.description = card.data.description.replace(/ /, ' brave ');
            if (kind === 1) card.data.alternate_greetings.splice(0, 0, 'new first');
            if (kind === 2) card.data.alternate_greetings.pop();
            if (kind === 3) card.data.extensions.depth_prompt.depth = 5;
            card.description = card.data.description;
            e.card = card;
            const json = JSON.stringify(card);
            await metadataDb.upsertCharacterFromWrite(directories, e.avatar, json);
            await write(e.avatar, json);
        }
        const cards = await library.cards(await library.ids(lib.TYPE.character, entries.map(e => e.avatar)));
        for (const [i, { avatar }] of entries.entries()) {
            const old = JSON.parse(/** @type {string} */ (await metadataDb.getCharacterCardJson(directories, avatar)));
            expect(storage.canonicalCardHash(cards[i])).toBe(storage.canonicalCardHash(old));
        }
        const { old, eng } = await bothPages({}, 'data_size', 'desc');
        expect(eng.ids).toEqual(old.ids);
    });

    test('writeCard repairs lone surrogates and counts an edit beside one as one', async () => {
        oracle.begin('LibraryEngine writeCard repairs lone surrogates and counts an edit beside one as one');
        const card = { spec: 'chara_card_v2', spec_version: '2.0', name: 'a\ud800b', data: { name: 'a\ud800b', description: 'x\udc00y😀z', alternate_greetings: ['\ud83d'] } };
        await write('lone.png', JSON.stringify(card));
        card.data.description = 'x\udc00Y😀z';
        expect((await write('lone.png', JSON.stringify(card))).records).toBe(2);
        const [stored] = await library.cards([await idOf('lone.png')]);
        expect(storage.canonicalJson(stored)).toBe(storage.canonicalJson(wellFormed(card)));
    });

    test('writeTag takes new tags\' ids in call order when their lookups finish out of order', async () => {
        await library.writeTag({ id: 'old', name: 'Old' });
        const ids = library.ids.bind(library);
        let first = true;
        library.ids = (type, keys) => {
            if (!first) return ids(type, keys);
            first = false;
            return new Promise(resolve => setTimeout(resolve, 50)).then(() => ids(type, keys));
        };
        const keys = ['slow', 'a', 'old', 'b', 'a', 'c'];
        const written = await Promise.all(keys.map(id => library.writeTag({ id, name: 'Same' })));
        const created = written.filter((_, i) => keys[i] !== 'old' && keys.indexOf(keys[i]) === i);
        expect(created).toEqual([...created].sort((x, y) => (x < y ? -1 : x > y ? 1 : 0)));
        expect(written[4]).toBe(written[1]);
        expect(written[2]).toBe((await ids(lib.TYPE.tag, ['old']))[0]);
        expect(new Set(written).size).toBe(5);
    });

    test('setAllowGlobalStyles and updateCharacter match the old store', async () => {
        oracle.begin('LibraryEngine setAllowGlobalStyles and updateEntity dateAdded and key match the old store');
        await setUpTags();
        const entries = library50(6);
        await writeBoth(entries);
        const [a, b, c] = entries;
        await metadataDb.setCharacterAllowGlobalStyles(directories, a.avatar, true);
        expect(await library.setAllowGlobalStyles(await idOf(a.avatar), true)).toBe(true);
        await metadataDb.setCharacterAllowGlobalStyles(directories, b.avatar, false);
        await library.setAllowGlobalStyles(await idOf(b.avatar), false);
        const before = library.store.stats().logBytes;
        await library.setAllowGlobalStyles(await idOf(b.avatar), false);
        expect(library.store.stats().logBytes).toBe(before);
        await metadataDb.setCharacterDateAdded(directories, c.avatar, 5);
        expect(await library.updateCharacter(await idOf(c.avatar), { dateAdded: 5 })).toBe(true);
        const renamed = 'char-000-renamed.png';
        await metadataDb.upsertCharacterFromWrite(directories, renamed, JSON.stringify(a.card));
        await metadataDb.setCharacterAllowGlobalStyles(directories, renamed, true);
        await metadataDb.setCharacterFav(directories, renamed, a.fav);
        await metadataDb.renameCharacterRow(directories, a.avatar, renamed);
        expect(await library.updateCharacter(await idOf(a.avatar), { avatar: renamed })).toBe(true);
        expect(await library.updateCharacter(await idOf(b.avatar), { avatar: renamed })).toBe(false);
        const avatars = [renamed, ...entries.slice(1).map(e => e.avatar)];
        const old = await metadataDb.getShallowByIds(directories, avatars);
        const rows = await library.characterRows(/** @type {any[]} */ (await library.entities(await library.ids(lib.TYPE.character, avatars))));
        for (const [i, avatar] of avatars.entries()) {
            const { id, lists, thumbnail, ...row } = rows[i];
            expect([id, lists, thumbnail]).toEqual([String(await idOf(avatar)), ['characters'], null]);
            expect(withoutNotesPrefix(row, entries[i].card)).toEqual(old[avatar]);
        }
        expect(await library.ids(lib.TYPE.character, [a.avatar])).toEqual([null]);
        for (const [field, order] of [['name', 'asc'], ['date_added', 'desc'], ['fav', 'desc']]) {
            const { old: o, eng } = await bothPages({ tags: { include: ['t-red'] } }, field, order);
            expect(eng.ids).toEqual(o.ids);
            const all = await bothPages({}, field, order);
            expect(all.eng.ids).toEqual(all.old.ids);
        }
    });

    test('findByHash matches the old store\'s import dedup lookups', async () => {
        oracle.begin('LibraryEngine findByHash matches the old store\'s import dedup lookups');
        const card = (/** @type {string} */ name) => JSON.stringify({ spec: 'chara_card_v2', spec_version: '2.0', name, data: { name, description: name } });
        const hex = (/** @type {number} */ n) => n.toString(16).padStart(64, '0');
        const cards = [['x1.png', 'one', hex(1), hex(11)], ['x2.png', 'two', hex(2), hex(12)], ['x3.png', 'one', hex(3), hex(13)]];
        for (const [avatar, name, content, avatarIdentity] of cards) {
            await metadataDb.upsertCharacterFromWrite(directories, avatar, card(name), content, avatarIdentity);
            await write(avatar, card(name), { contentHash: content, avatarIdentityHash: avatarIdentity });
        }
        const identity = (/** @type {string} */ name) => storageNormalize.computeContentIdentityHash(JSON.parse(card(name)));
        const lookups = [
            [metadataDb.findCharacterIdByContentHash, (/** @type {string} */ h) => library.findByHash(lib.HASH.content, h), [hex(2), hex(9), null]],
            [metadataDb.findCharacterIdByContentIdentityHash, (/** @type {string} */ h) => library.findByHash(lib.HASH.identity, h), [identity('two'), identity('none'), null]],
            [metadataDb.findCharacterIdByAvatarIdentityHash, (/** @type {string} */ h) => library.findByHash(lib.HASH.avatarIdentity, h), [hex(13), hex(9), null]],
        ];
        for (const [oldFind, engFind, hashes] of lookups) {
            for (const h of /** @type {any[]} */ (hashes)) {
                const found = await /** @type {any} */ (engFind)(h);
                expect(found === null ? null : (await library.avatars([found]))[0]).toBe(await /** @type {any} */ (oldFind)(directories, h));
            }
        }
    });

    test('query includeHidden counts entities of the listed kinds less the page rows', async () => {
        await library.tags.create({ id: 't-red', name: 'Red' });
        for (let i = 0; i < 12; i++) {
            const { id } = await write(`c${i}.png`, JSON.stringify({ name: `C${i}`, data: { name: `C${i}` } }));
            if (i % 2) await library.tags.assign(id, 't-red');
        }
        for (let i = 0; i < 5; i++) await library.tags.assign(BigInt(await writeHistory(library, { name: `H${i}` })), 't-red');
        for (const [within, all] of [[{ characters: true, histories: true }, 17], [{ characters: true }, 12], [{ histories: true }, 5]]) {
            const r = await library.query({ within, tags: { include: ['t-red'] }, limit: 3, includeHidden: true });
            expect({ hidden: r.hidden, approx: r.approxHidden }).toEqual({ hidden: all - 3, approx: false });
        }
    });

    test('writeCard respaces alternate_greetings when an insert has no room', async () => {
        oracle.begin('LibraryEngine writeCard respaces alternate_greetings when an insert has no room');
        const avatar = 'crowded.png';
        const card = { spec: 'chara_card_v2', spec_version: '2.0', name: 'c', data: { name: 'c', alternate_greetings: ['a', 'b'] } };
        await write(avatar, JSON.stringify(card));
        for (let k = 0; k < 25; k++) {
            card.data.alternate_greetings.splice(1, 0, `m${k}`);
            await write(avatar, JSON.stringify(card));
        }
        const [stored] = await library.cards([await idOf(avatar)]);
        expect(/** @type {any} */ (stored).data.alternate_greetings).toEqual(card.data.alternate_greetings);
    });
});
