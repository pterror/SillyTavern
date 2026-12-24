import { describe, test, expect, beforeAll, beforeEach, afterEach } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';

import { oldStoreOracle } from './util/old-store-oracle.js';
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
/** @type {typeof import('../public/scripts/hash-utils.js')} */
let hashUtils;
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
    hashUtils = await import('../public/scripts/hash-utils.js');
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

async function writeBoth(entries) {
    for (const { avatar, card, fav, tags, added } of entries) {
        const json = JSON.stringify(card);
        await metadataDb.upsertCharacterFromWrite(directories, avatar, json);
        await metadataDb.setCharacterDateAdded(directories, avatar, added);
        await metadataDb.setCharacterFav(directories, avatar, fav);
        await library.writeCard(directories, avatar, json, { dateAdded: added });
        await library.setFav(lib.TYPE.character, avatar, fav);
        for (const t of tags) {
            await metadataDb.assignEntityTag(directories, avatar, t);
            await library.assignTag(lib.TYPE.character, avatar, t, true);
        }
    }
}

/**
 * @param {number} n
 * @param {number} seed
 */
async function writeGroupsBoth(n, seed) {
    const r = rng(seed);
    const groups = [];
    for (let i = 0; i < n; i++) {
        const id = String(1_700_000_000_000 + seed * 1000 + i);
        const group = {
            id,
            name: NAMES[Math.floor(r() * NAMES.length)],
            members: Array.from({ length: Math.floor(r() * 4) }, (_, k) => `m${k}-${i}.png`),
            avatar_url: r() < 0.5 ? '' : `g${i}.png`,
            allow_self_responses: r() < 0.5,
            activation_strategy: Math.floor(r() * 3),
            generation_mode: 0,
            disabled_members: r() < 0.3 ? ['x.png'] : [],
            fav: r() < 0.4,
            chat_id: id,
            chats: [id],
            auto_mode_delay: 5,
            generation_mode_join_prefix: '',
            generation_mode_join_suffix: r() < 0.3 ? '\n' : '',
            ...(r() < 0.3 ? { hideMutedSprites: true } : {}),
            ...(r() < 0.3 ? { someone_elses: { a: [1, 'x'] } } : {}),
        };
        fs.writeFileSync(path.join(directories.groups, `${id}.json`), JSON.stringify(group));
        await metadataDb.upsertGroupRow(directories, id, group.name, { fav: group.fav, group });
        const row = /** @type {any} */ (await metadataDb.queryEntities(directories, { ids: [id], groupsOnly: true })).rows[0];
        await library.writeGroup(group, { dateAdded: row.date_added });
        for (const t of TAG_IDS.filter(() => r() < 0.35)) {
            await metadataDb.assignEntityTag(directories, id, t);
            await library.assignTag(lib.TYPE.group, id, t, true);
        }
        groups.push(group);
    }
    return groups;
}

/**
 * @param {Record<string, any>} group
 */
function withoutChats(group) {
    const copy = { ...group };
    delete copy.chat_id;
    delete copy.chats;
    return copy;
}

async function setUpTags() {
    for (const id of TAG_IDS) {
        await metadataDb.createTagDefinition(directories, { id, name: id });
        await library.writeTag({ id, name: id });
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
    const eng = await read(p => library.query(p));
    return { old, eng };
}

describe('LibraryEngine', () => {
    test('cards() matches the old store and an unchanged writeCard writes no records', async () => {
        oracle.begin('LibraryEngine cards() matches the old store and an unchanged writeCard writes no records');
        await setUpTags();
        const entries = library50();
        await writeBoth(entries);
        const cards = await library.cards(entries.map(e => e.avatar));
        for (const [i, { avatar, card, fav }] of entries.entries()) {
            const old = JSON.parse(/** @type {string} */ (await metadataDb.getCharacterCardJson(directories, avatar)));
            expect(storage.canonicalCardHash(cards[i])).toBe(storage.canonicalCardHash(old));
            expect(storage.canonicalCardHash(cards[i])).toBe(storage.canonicalCardHash(storage.cardWithStoredFav(card, fav)));
            const again = await library.writeCard(directories, avatar, JSON.stringify(card));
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
        const rows = await library.listRows(/** @type {any[]} */ (ents));
        for (const [i, avatar] of avatars.entries()) {
            const { thumbnail, avatar_ref: ref, ...row } = rows[i];
            expect(thumbnail).toBeNull();
            expect(ref).toBe(`/thumbnail?type=avatar&file=${encodeURIComponent(avatar)}`);
            expect(withoutNotesPrefix(row, entries[i].card)).toEqual(old[avatar]);
        }
        const narrow = await library.entities(ents.map(e => e?.id ?? null), lib.listRowValues());
        expect(narrow.map(e => e?.hashes)).toEqual(ents.map(e => e?.hashes));
        expect(await library.listRows(/** @type {any[]} */ (narrow))).toEqual(await library.listRows(/** @type {any[]} */ (ents)));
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
            await library.writeCard(directories, e.avatar, json);
        }
        const cards = await library.cards(entries.map(e => e.avatar));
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
        await library.writeCard(directories, 'lone.png', JSON.stringify(card));
        card.data.description = 'x\udc00Y😀z';
        expect((await library.writeCard(directories, 'lone.png', JSON.stringify(card))).records).toBe(2);
        const [stored] = await library.cards(['lone.png']);
        expect(storage.canonicalJson(stored)).toBe(storage.canonicalJson(wellFormed(card)));
    });

    test('query and groups() match the old store for groups', async () => {
        oracle.begin('LibraryEngine query and groups() match the old store for groups');
        await setUpTags();
        await writeBoth(library50(5));
        const groups = await writeGroupsBoth(12, 6);
        for (const filter of [...QUERIES, { groupsOnly: true }, { groupsOnly: true, fav: true, tags: { include: ['t-red'] } }]) {
            for (const [field, order] of SORTS) {
                const { old, eng } = await bothPages(filter, field, order);
                expect({ filter, field, order, ids: eng.ids }).toEqual({ filter, field, order, ids: old.ids });
                const exact = !old.approx && !eng.approx;
                expect(exact ? eng.total : null).toBe(exact ? old.total : null);
            }
        }
        const params = { groupsOnly: true, sortField: 'name', limit: 100 };
        const oldRows = /** @type {any} */ (await metadataDb.queryEntities(directories, oldStoreParams(params))).rows;
        const engRows = (await library.query(params)).rows;
        expect(engRows.map(r => r.id)).toEqual(oldRows.map(r => r.id));
        const files = Object.fromEntries(groups.map(g => [g.id, JSON.parse(fs.readFileSync(path.join(directories.groups, `${g.id}.json`), 'utf8'))]));
        const oldTags = /** @type {Record<string, string[]>} */ (await metadataDb.getEntityTagIdsForMany(directories, groups.map(g => g.id), { type: 'group' }));
        for (const [i, row] of engRows.entries()) {
            const o = oldRows[i];
            const hydrated = { ...withoutChats(files[o.id]), fav: o.fav, date_added: o.date_added, date_last_chat: o.date_last_chat, chat_size: o.chat_size, tag_ids: [...oldTags[o.id]].sort() };
            const { member_thumbnails: memberThumbnails, avatar_thumbnail: avatarThumbnail, ...item } = /** @type {Record<string, any>} */ (row.item);
            expect(avatarThumbnail).toBeNull();
            expect(item).toEqual(hydrated);
            expect(Object.keys(memberThumbnails)).toEqual((hydrated.members ?? []).slice(0, 4));
        }
        const oldHashes = /** @type {any} */ (await metadataDb.queryEntities(directories, { ...oldStoreParams(params), wantRows: false, wantHashes: true })).hashRows;
        const engHashes = /** @type {any[]} */ ((await library.query({ ...params, includeRows: false, includeHashes: true })).hashRows);
        const batch = await library.groups(engHashes.map(h => h.id));
        for (const [i, h] of engHashes.entries()) {
            expect([h.favHash, h.tagIdsHash]).toEqual([oldHashes[i].favHash, oldHashes[i].tagIdsHash]);
            expect(h.contentHash).toBe(hashUtils.groupDigestContentHash(batch[i]) >>> 0);
        }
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

    test('groupObject decodes retired field 57 as retiredHideMutedSprites', () => {
        oracle.begin('LibraryEngine groupObject decodes retired field 57 as retiredHideMutedSprites');
        const stored = { key: 'g', values: [{ field: lib.GROUP_FIELD.name, text: 'G' }, { field: 57, json: 'true' }], items: [] };
        expect(lib.groupObject(/** @type {any} */ (stored))).toEqual({ id: 'g', name: 'G', retiredHideMutedSprites: true });
    });

    test('writeCard and writeGroup take over the id and messages of a tree entity with their key', async () => {
        oracle.begin('LibraryEngine writeCard and writeGroup take over the id and messages of a tree entity with their key');
        const [stem, gid] = [101n, 102n];
        library.nextId = 200n;
        await library.store.commit([
            { kind: 'entityCreate', entity: stem, type: lib.TYPE.tree, key: 'Old Friend', added: 1 },
            { kind: 'entityCreate', entity: gid, type: lib.TYPE.tree, key: '1700000000009', added: 1 },
            { kind: 'keyMap', user: 1n, key: Buffer.from('u') },
            { kind: 'messageAppend', id: 1n, owner: stem, time: 5, text: 'kept', flags: 0, user: 1n },
        ]);
        const { id } = await library.writeCard(directories, 'Old Friend.png', JSON.stringify({ name: 'Old Friend', data: { name: 'Old Friend' } }));
        expect(id).toBe(stem);
        const { id: g } = await library.writeGroup({ id: '1700000000009', name: 'G', members: [] });
        expect(g).toBe(gid);
        expect(await library.ids(lib.TYPE.tree, ['Old Friend', '1700000000009'])).toEqual([null, null]);
        const [entity] = await library.entities([stem]);
        expect([entity?.type, entity?.key]).toEqual([lib.TYPE.character, 'Old Friend.png']);
        expect((await library.query({ sortField: 'name', limit: 10 })).rows.map(r => r.id).sort()).toEqual(['1700000000009', 'Old Friend.png']);
        expect((await library.writeCard(directories, 'New.png', JSON.stringify({ name: 'New' }))).id).toBe(200n);
    });

    test('writeGroup stores each change to members and disabled_members', async () => {
        oracle.begin('LibraryEngine writeGroup stores each change to members and disabled_members');
        const group = { id: '1700000000001', name: 'G', members: ['a.png', 'b.png', 'c.png'], disabled_members: [], avatar_url: '', allow_self_responses: false, chat_id: '1', chats: ['1'], unknown_key: { x: 1 } };
        await library.writeGroup(group);
        const steps = [
            { ...group, members: ['a.png', 'b.png', 'c.png'] },
            { ...group, members: ['d.png', 'a.png', 'b.png', 'c.png'] },
            { ...group, members: ['d.png', 'a.png', 'c.png'] },
            { ...group, members: ['d.png', 'a.png', 'c.png'], disabled_members: ['a.png'] },
            { ...group, members: ['d.png', 'a.png', 'c.png'], disabled_members: ['a.png'], name: 'G2' },
            { ...group, members: [], disabled_members: ['a.png'], name: 'G2', fav: true },
        ];
        for (const next of steps) {
            await library.writeGroup(/** @type {any} */ (next));
            const [stored] = await library.groups([group.id]);
            const want = withoutChats(/** @type {any} */ (next));
            const thumbnails = Object.fromEntries(want.members.slice(0, 4).map((/** @type {string} */ m) => [m, null]));
            expect(stored).toEqual({ ...want, thing: expect.stringMatching(/^\d+$/), fav: !!want.fav, tag_ids: [], member_thumbnails: thumbnails, avatar_thumbnail: null });
        }
    });

    test('setAllowGlobalStyles and updateEntity dateAdded and key match the old store', async () => {
        oracle.begin('LibraryEngine setAllowGlobalStyles and updateEntity dateAdded and key match the old store');
        await setUpTags();
        const entries = library50(6);
        await writeBoth(entries);
        const [a, b, c] = entries;
        await metadataDb.setCharacterAllowGlobalStyles(directories, a.avatar, true);
        expect(await library.setAllowGlobalStyles(a.avatar, true)).toBe(true);
        await metadataDb.setCharacterAllowGlobalStyles(directories, b.avatar, false);
        await library.setAllowGlobalStyles(b.avatar, false);
        const before = library.store.stats().logBytes;
        await library.setAllowGlobalStyles(b.avatar, false);
        expect(library.store.stats().logBytes).toBe(before);
        await metadataDb.setCharacterDateAdded(directories, c.avatar, 5);
        expect(await library.updateEntity(lib.TYPE.character, c.avatar, { dateAdded: 5 })).toBe(true);
        const renamed = 'char-000-renamed.png';
        await metadataDb.upsertCharacterFromWrite(directories, renamed, JSON.stringify(a.card));
        await metadataDb.setCharacterAllowGlobalStyles(directories, renamed, true);
        await metadataDb.setCharacterFav(directories, renamed, a.fav);
        await metadataDb.renameCharacterRow(directories, a.avatar, renamed);
        expect(await library.updateEntity(lib.TYPE.character, a.avatar, { key: renamed })).toBe(true);
        expect(await library.updateEntity(lib.TYPE.character, b.avatar, { key: renamed })).toBe(false);
        const avatars = [renamed, ...entries.slice(1).map(e => e.avatar)];
        const old = await metadataDb.getShallowByIds(directories, avatars);
        const rows = await library.listRows(/** @type {any[]} */ (await library.entities(await library.ids(lib.TYPE.character, avatars))));
        for (const [i, avatar] of avatars.entries()) {
            const { thumbnail, avatar_ref: ref, ...row } = rows[i];
            expect(thumbnail).toBeNull();
            expect(ref).toBe(`/thumbnail?type=avatar&file=${encodeURIComponent(avatar)}`);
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
            await library.writeCard(directories, avatar, card(name), { contentHash: content, avatarIdentityHash: avatarIdentity });
        }
        const identity = (/** @type {string} */ name) => storageNormalize.computeContentIdentityHash(JSON.parse(card(name)));
        const lookups = [
            [metadataDb.findCharacterIdByContentHash, (/** @type {string} */ h) => library.findByHash(lib.HASH.content, h), [hex(2), hex(9), null]],
            [metadataDb.findCharacterIdByContentIdentityHash, (/** @type {string} */ h) => library.findByHash(lib.HASH.identity, h), [identity('two'), identity('none'), null]],
            [metadataDb.findCharacterIdByAvatarIdentityHash, (/** @type {string} */ h) => library.findByHash(lib.HASH.avatarIdentity, h), [hex(13), hex(9), null]],
        ];
        for (const [oldFind, engFind, hashes] of lookups) {
            for (const h of /** @type {any[]} */ (hashes)) expect(await /** @type {any} */ (engFind)(h)).toBe(await /** @type {any} */ (oldFind)(directories, h));
        }
    });

    test('query includeHidden counts entities of the listed kinds less the page rows', async () => {
        oracle.begin('LibraryEngine query includeHidden counts entities of the listed kinds less the page rows');
        await setUpTags();
        await writeBoth(library50(7));
        await writeGroupsBoth(5, 7);
        for (const params of [{ includeGroups: true }, { includeGroups: false }, { groupsOnly: true }]) {
            const r = await library.query({ ...params, tags: { include: ['t-red'] }, limit: 7, includeHidden: true });
            const all = params.includeGroups === false
                ? await metadataDb.queryCharacters(directories, { wantRows: false, wantTotal: true })
                : await metadataDb.queryEntities(directories, { wantRows: false, wantTotal: true, groupsOnly: params.groupsOnly === true });
            expect({ hidden: r.hidden, approx: r.approxHidden }).toEqual({ hidden: Number(all?.total) - r.rows.length, approx: false });
        }
    });

    test('writeCard respaces alternate_greetings when an insert has no room', async () => {
        oracle.begin('LibraryEngine writeCard respaces alternate_greetings when an insert has no room');
        const avatar = 'crowded.png';
        const card = { spec: 'chara_card_v2', spec_version: '2.0', name: 'c', data: { name: 'c', alternate_greetings: ['a', 'b'] } };
        await library.writeCard(directories, avatar, JSON.stringify(card));
        for (let k = 0; k < 25; k++) {
            card.data.alternate_greetings.splice(1, 0, `m${k}`);
            await library.writeCard(directories, avatar, JSON.stringify(card));
        }
        const [stored] = await library.cards([avatar]);
        expect(/** @type {any} */ (stored).data.alternate_greetings).toEqual(card.data.alternate_greetings);
    });
});
