/* global BigInt */
import { describe, test, expect, beforeAll, beforeEach, afterEach } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';

import { writeHistory } from './converted-user.fixture.js';
import { testTmpdir } from './util/temp-run-root.js';

/** @type {typeof import('../src/library-engine.js')} */
let lib;
/** @type {any} */
let engine;
/** @type {string} */
let tempDir;
/** @type {import('../src/library-engine.js').LibraryEngine} */
let library;

beforeAll(async () => {
    lib = await import('../src/library-engine.js');
    engine = (await import('../engine/load.js')).loadEngine().binding;
});

beforeEach(async () => {
    tempDir = fs.mkdtempSync(path.join(testTmpdir(), 'st-library-search-test-'));
    library = await lib.LibraryEngine.open(engine, path.join(tempDir, 'store'));
});

afterEach(async () => {
    await library.close();
    fs.rmSync(tempDir, { recursive: true, force: true });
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

const ALL = { characters: true, histories: true };
const cardOf = (/** @type {string} */ name, /** @type {string} */ description) => JSON.stringify({ spec: 'chara_card_v2', spec_version: '2.0', name, description, data: { name, description } });

const WORDS = ['dark', 'knight', 'dragon', 'drab', 'love', 'quokka', 'east', 'the'];
const tokens = (/** @type {string} */ s) => s.toLowerCase().match(/[a-z0-9]+/g) ?? [];

function holds(value, phrase, prefix) {
    const v = tokens(value);
    const p = tokens(phrase);
    for (let i = 0; i + p.length <= v.length; i++) {
        if (p.every((t, k) => v[i + k] === t || (prefix && k === p.length - 1 && t.length >= 2 && v[i + k].startsWith(t)))) return true;
    }
    return false;
}

/**
 * @param {number} n
 */
async function build(n) {
    const r = rng(7);
    const pick = () => WORDS[Math.floor(r() * WORDS.length)];
    await library.tags.create({ id: 't-riders', name: 'dragon riders' });
    await library.tags.create({ id: 't-love', name: 'love' });
    /** @type {Map<string, { name: string, description: string, riders: boolean }>} by id */
    const model = new Map();
    for (let i = 0; i < n; i++) {
        const name = `${pick()} ${pick()}`;
        const fav = r() < 0.3;
        const riders = r() < 0.3;
        const isHistory = r() < 0.2;
        const description = isHistory ? '' : Array.from({ length: Math.floor(r() * 6) }, pick).join(' ');
        const id = isHistory
            ? await writeHistory(library, { name, fav, added: 1000 + i })
            : String((await library.writeCard({ avatar: `c${i}.png` }, cardOf(name, description), { dateAdded: 1000 + i, fav })).id);
        if (riders) await library.tags.assign(BigInt(id), 't-riders');
        model.set(id, { name, description, riders });
    }
    return model;
}

async function allPages(params) {
    const keys = [];
    let cursor;
    let first;
    for (let page = 0; page < 1000; page++) {
        const out = /** @type {any} */ (await library.query({ within: ALL, ...params, cursor, offset: cursor === undefined ? keys.length : 0 }));
        first ??= out;
        keys.push(...out.rows.map((/** @type {any} */ row) => row.id));
        if (out.rows.length === 0 || (out.cursor === undefined && out.rows.length < params.limit)) break;
        cursor = out.cursor;
    }
    return { keys, first };
}

describe('LibraryEngine.query search', () => {
    test('pages every match once in each order', async () => {
        const model = await build(150);
        const body = (/** @type {any} */ x, /** @type {string} */ w, /** @type {boolean} */ prefix) => holds(x.description, w, prefix);
        const cases = [
            { search: 'dark', match: (/** @type {any} */ x) => holds(x.name, 'dark', true) || body(x, 'dark', false) },
            { search: 'dr', match: (/** @type {any} */ x) => holds(x.name, 'dr', true) || body(x, 'dr', false) || x.riders },
            { search: 'name:dark', match: (/** @type {any} */ x) => holds(x.name, 'dark', true) },
            { search: 'love -name:the', match: (/** @type {any} */ x) => (holds(x.name, 'love', true) || body(x, 'love', false)) && !holds(x.name, 'the', false) },
            { search: '"dark kn', match: (/** @type {any} */ x) => holds(x.name, 'dark kn', true) || body(x, 'dark kn', true) },
            { search: '"dark kn"', match: (/** @type {any} */ x) => holds(x.name, 'dark kn', false) || body(x, 'dark kn', false) },
            { search: 'tag:riders', match: (/** @type {any} */ x) => x.riders },
        ];
        for (const c of cases) {
            const want = [...model.keys()].filter(k => c.match(model.get(k))).sort();
            const relevance = await allPages({ search: c.search, sortField: 'search', limit: 7 });
            expect([...relevance.keys].sort()).toEqual(want);
            expect(relevance.keys.length).toBe(want.length);
            for (const sort of [{ sortField: 'name' }, { sortField: 'name', sortOrder: 'desc' }, { sortField: 'fav', sortOrder: 'desc' }, { sortField: 'date_added', sortOrder: 'desc' }]) {
                const searched = await allPages({ search: c.search, ...sort, limit: 7 });
                const listed = want.length === 0 ? { keys: [] } : await allPages({ ids: want.map(BigInt), ...sort, limit: 7 });
                expect(searched.keys).toEqual(listed.keys);
            }
        }
    }, 120_000);

    test('ranks tag-only matches after text matches', async () => {
        const model = await build(150);
        const textMatch = (/** @type {any} */ x) => holds(x.name, 'dr', true) || holds(x.description, 'dr', false);
        for (const sort of [{ tieSortField: 'name' }, { tieSortField: 'name', tieSortOrder: 'desc' }, { tieSortField: 'date_added', tieSortOrder: 'desc' }]) {
            const listed = async (/** @type {string[]} */ ids) => (await allPages({ ids: ids.map(BigInt), sortField: sort.tieSortField, sortOrder: sort.tieSortOrder, limit: 7 })).keys;
            const riders = [...model.keys()].filter(k => model.get(k)?.riders);
            const searched = await allPages({ search: 'riders', sortField: 'search', ...sort, limit: 7 });
            expect(searched.keys).toEqual(await listed(riders));
            const tied = riders.filter(k => !textMatch(model.get(k)));
            const dr = (await allPages({ search: 'dr', sortField: 'search', ...sort, limit: 7 })).keys;
            const at = Math.min(...tied.map(k => dr.indexOf(k)));
            expect(dr.slice(at, at + tied.length).sort()).toEqual([...tied].sort());
            expect(dr.slice(at, at + tied.length)).toEqual(await listed(tied));
        }
    }, 120_000);

    test('a quoted phrase matches what name:"..." matches', async () => {
        const card = async (/** @type {string} */ name, /** @type {string} */ description) => (await library.writeCard({ avatar: `${name}.png` }, cardOf(name, description))).id;
        await card('a b c', '');
        await card('Alpha Beta Gamma', '');
        const other = await card('Other', 'nothing here');
        await library.tags.create({ id: 't-ten', name: '10/10' });
        await library.tags.assign(other, 't-ten');
        const find = async (/** @type {string} */ s) => (/** @type {any} */ (await library.query({ search: s, sortField: 'search', limit: 10 }))).rows.map((/** @type {any} */ r) => r.id).sort();
        for (const phrase of ['a b c', 'alpha beta gamma', 'alpha beta']) {
            const named = await find(`name:"${phrase}"`);
            expect(named.length).toBeGreaterThan(0);
            expect(await find(`"${phrase}"`)).toEqual(named);
        }
        expect(await find('10/10')).toEqual([String(other)]);
        expect(await find('tag:10/10')).toEqual([String(other)]);
        expect(await find('"10/10"')).toEqual([String(other)]);
    });

    test('the next query sees a written card, and one that went to the bin', async () => {
        const { id } = await library.writeCard({ avatar: 'a.png' }, cardOf('Quiet', 'an old tower'));
        const find = async (/** @type {string} */ s) => (/** @type {any} */ (await library.query({ search: s, sortField: 'search', limit: 5 }))).rows.map((/** @type {any} */ r) => r.id);
        expect(await find('tower')).toEqual([String(id)]);
        await library.writeCard(id, cardOf('Quiet', 'an old castle'));
        expect(await find('tower')).toEqual([]);
        expect(await find('castle')).toEqual([String(id)]);
        await library.store.commit([{ kind: 'binned', entity: id, time: 1 }]);
        expect(await find('castle')).toEqual([]);
    });
});

describe('LibraryEngine.keepPairs', () => {
    test('builds word pairs from the first write without a rebuild', async () => {
        const phrase = async () => (/** @type {any} */ (await library.query({ within: ALL, search: '"dark knight"', sortField: 'search', limit: 100 }))).rows.map((/** @type {any} */ r) => r.id).sort();
        await build(60);
        const without = await phrase();
        await library.close();
        fs.rmSync(path.join(tempDir, 'store'), { recursive: true, force: true });
        library = await lib.LibraryEngine.open(engine, path.join(tempDir, 'store'));
        await library.keepPairs();
        await build(60);
        expect(await library.pairsBuilt()).toBe(true);
        expect(await phrase()).toEqual(without);
    });
});
