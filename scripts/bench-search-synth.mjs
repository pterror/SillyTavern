#!/usr/bin/env node
/* eslint-env node */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export const QUERIES = [
    'girl', 'the', 'love', 'dragon', 'vampire', 'detective', 'saxophone', 'quokka', 'dr', 'dra',
    'dark knight', 'the girl', 'vampire love', 'the dark knight', 'girl love dragon',
    '"dark knight"', '"the dragon"', 'tag:dragon', 'name:dr', 'girl -tag:vampire',
];

const HELP = `Measures searches and edits in the engine, without a server, on made-up characters.

  bun scripts/bench-search-synth.mjs [--cards 5000] [--edits 50] [--store <dir>]

  --cards <n>    how many characters to make
  --edits <n>    how many of them to edit, each followed by a search for the edit
  --store <dir>  a new or empty folder to keep the made store in, or one an earlier run kept, which is used as it is
                 (its edits stay). Default: a temporary folder, deleted at the end`;

const VOCABULARY = 20_000;
const WRITES_AT_ONCE = 64;

/** Share of the characters with the term. Single words: a real library's shares, from engine/examples/search.rs. */
const DESCRIPTION_SHARES = {
    the: 0.86, dark: 0.3, love: 0.27, girl: 0.2, dragon: 0.03, knight: 0.016, vampire: 0.013, dr: 0.012, detective: 0.0064,
    'dark knight': 0.002, saxophone: 0.00023, quokka: 0.000042,
};
const NAME_SHARES = { the: 0.031, girl: 0.0036, dr: 0.0016, dragon: 0.00084, love: 0.00079, dark: 0.00076, knight: 0.00054, vampire: 0.00028 };
const TAG_SHARES = { girl: 0.1, love: 0.05, dragon: 0.02, vampire: 0.02 };

/**
 * The same characters on every run.
 * @param {import('../src/library-engine.js').LibraryEngine} lib an empty store
 * @param {number} cards
 */
async function makeCharacters(lib, cards) {
    let state = 20260926;
    const random = () => {
        state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
        return state / 2 ** 32;
    };
    const syllables = ['ka', 'ro', 'mi', 'ten', 'shu', 'lor', 'vek', 'an', 'el', 'fi', 'gor', 'hu', 'is', 'jun', 'pra', 'qui'];
    const terms = Object.keys(DESCRIPTION_SHARES);
    /** @type {Set<string>} */
    const words = new Set();
    while (words.size < VOCABULARY) {
        const word = Array.from({ length: 1 + Math.floor(random() * 4) }, () => syllables[Math.floor(random() * syllables.length)]).join('');
        if (!terms.some(term => word.startsWith(term))) words.add(word);
    }
    const vocabulary = [...words];
    // The nth word is about 1/n as frequent as the first, as in natural text.
    const word = () => vocabulary[Math.floor(VOCABULARY ** random()) - 1];
    /** @param {number} length @param {Record<string, number>} [shares] */
    const text = (length, shares = {}) => {
        const out = Array.from({ length }, word);
        for (const [term, share] of Object.entries(shares)) {
            if (random() < share) out.splice(Math.floor(random() * (out.length + 1)), 0, term);
        }
        return out.join(' ');
    };

    await lib.keepPairs();
    /** @type {[bigint, number][]} */
    const tagShares = [];
    for (const [name, share] of Object.entries(TAG_SHARES)) tagShares.push([await lib.writeTag({ id: name, name }), share]);
    lib.beginBatch();
    try {
        for (let from = 0; from < cards; from += WRITES_AT_ONCE) {
            await Promise.all(Array.from({ length: Math.min(WRITES_AT_ONCE, cards - from) }, (_, i) => {
                const name = text(2, NAME_SHARES);
                const data = {
                    name,
                    description: text(450, DESCRIPTION_SHARES),
                    personality: text(60),
                    scenario: text(80),
                    first_mes: text(240),
                    mes_example: text(220),
                    creator_notes: text(110),
                    alternate_greetings: [text(360), text(360)],
                    tags: [],
                    extensions: {},
                };
                const tags = tagShares.filter(([, share]) => random() < share).map(([id]) => id);
                const card = JSON.stringify({ spec: 'chara_card_v2', spec_version: '2.0', name, data });
                return lib.writeCard({}, `made-${from + i}.png`, card, { dateAdded: Date.UTC(2026, 0, 1) + from + i, tags });
            }));
        }
    } finally {
        lib.endBatch();
    }
}

/**
 * @param {() => Promise<unknown>} run
 * @returns {Promise<number>}
 */
async function median(run) {
    await run();
    const times = [];
    for (let i = 0; i < 7; i++) {
        const t = performance.now();
        await run();
        times.push(performance.now() - t);
    }
    times.sort((a, b) => a - b);
    return times[3];
}

async function main() {
    const { values } = parseArgs({ options: { store: { type: 'string' }, cards: { type: 'string', default: '5000' }, edits: { type: 'string', default: '50' }, help: { type: 'boolean' } } });
    if (values.help) return console.log(HELP);
    const [cards, edits] = [values.cards, values.edits].map(Number);
    if (![cards, edits].every(n => Number.isInteger(n) && n > 0)) throw new Error('--cards and --edits need a positive whole number');
    const { setConfigFilePath } = await import('../src/util.js');
    setConfigFilePath(path.join(REPO_ROOT, 'default', 'config.yaml'));
    const { LibraryEngine } = await import('../src/library-engine.js');
    const { loadEngine } = await import('../engine/load.js');
    const dir = values.store ? path.resolve(values.store) : fs.mkdtempSync(path.join(os.tmpdir(), 'st-bench-search-'));
    const kept = fs.existsSync(dir) && fs.readdirSync(dir).length > 0;
    const lib = await LibraryEngine.open(loadEngine().binding, dir);
    try {
        if (!kept) {
            const t = performance.now();
            await makeCharacters(lib, cards);
            console.log(JSON.stringify({ phase: 'make', cards, s: Number(((performance.now() - t) / 1000).toFixed(1)) }));
        }
        for (const search of QUERIES) {
            for (const sortField of ['search', 'name']) {
                const query = () => lib.query({ search, sortField, limit: 50, includeGroups: true });
                const ms = await median(query);
                const out = /** @type {any} */ (await query());
                console.log(JSON.stringify({ phase: 'query', q: search, order: sortField, median_ms: Number(ms.toFixed(3)), rows: out.rows.length, total: out.total, approx: out.approxTotal }));
            }
        }
        const page = /** @type {any} */ (await lib.query({ sortField: 'name', limit: edits }));
        let found = 0;
        const write = [];
        const queryMs = [];
        for (const [i, row] of page.rows.entries()) {
            const [card] = /** @type {any[]} */ (await lib.cards([row.id]));
            const word = `freshjs${i}word`;
            card.data = { ...card.data, description: `${card.data?.description ?? ''} ${word}` };
            let t = performance.now();
            await lib.writeCard({}, row.id, JSON.stringify(card), { dateAdded: row.date_added });
            write.push(performance.now() - t);
            t = performance.now();
            const hit = /** @type {any} */ (await lib.query({ search: word, sortField: 'search', limit: 5 }));
            queryMs.push(performance.now() - t);
            if (hit.rows.some((/** @type {any} */ r) => r.id === row.id)) found++;
        }
        const p50 = (/** @type {number[]} */ xs) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];
        console.log(JSON.stringify({ phase: 'freshness', edits: page.rows.length, found_by_next_query: found, write_ms_p50: Number(p50(write).toFixed(3)), query_ms_p50: Number(p50(queryMs).toFixed(3)) }));
    } finally {
        await lib.close();
        if (!values.store) fs.rmSync(dir, { recursive: true, force: true });
    }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    await main();
}
