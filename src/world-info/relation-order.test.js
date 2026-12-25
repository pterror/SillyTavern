import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'bun:test';

import { testEngine } from '../../tests/util/test-engines.js';
import { testTmpdir } from '../../tests/util/temp-run-root.js';
import { isRelationOrder, relationListsAfter, relationOrderForFile, relationPlaces } from './relation-order.js';

const IN = 1;
const TARGET = 9n;

/** @param {bigint[]} order @param {any[]} records */
function placed(order, records) {
    const list = [...order];
    for (const { place, after, first } of records) {
        list.splice(list.indexOf(place), 1);
        list.splice(first ? 0 : list.indexOf(after) + 1, 0, place);
    }
    return list;
}

test('placing brings a list to the wanted order, and moves nothing that can stay', () => {
    const now = [1n, 2n, 3n, 4n, 5n];
    const list = { kind: IN, target: TARGET, sources: now };
    assert.deepEqual(relationPlaces(list, now), []);
    assert.deepEqual(relationPlaces(list, [2n, 3n, 4n, 5n, 1n]), [{ kind: 'relationPlace', place: 1n, relationKind: IN, target: TARGET, first: false, after: 5n }]);
    assert.deepEqual(relationPlaces(list, [5n, 1n, 2n, 3n, 4n]), [{ kind: 'relationPlace', place: 5n, relationKind: IN, target: TARGET, first: true }]);
    let seed = 1;
    const random = (/** @type {number} */ below) => (seed = (seed * 48271) % 2147483647) % below;
    for (let i = 0; i < 200; i++) {
        const wanted = [...now];
        for (let j = wanted.length - 1; j > 0; j--) {
            const other = random(j + 1);
            [wanted[j], wanted[other]] = [wanted[other], wanted[j]];
        }
        assert.deepEqual(placed(now, relationPlaces(list, wanted)), wanted);
    }
});

test('what the wanted order leaves out goes last, and what the list has not is skipped', () => {
    const now = [1n, 2n, 3n, 4n];
    assert.deepEqual(placed(now, relationPlaces({ kind: IN, target: TARGET, sources: now }, [4n, 77n, 2n])), [4n, 2n, 1n, 3n]);
});

test('a relation that was there keeps its place, and a new one goes last', () => {
    const to = (/** @type {bigint[]} */ ...targets) => targets.map(target => ({ kind: IN, targetEntry: String(target) }));
    const written = [
        { id: 1n, before: [], after: to(TARGET) },
        { id: 2n, before: to(TARGET), after: to(TARGET, 8n) },
        { id: 3n, before: to(TARGET), after: to(TARGET) },
        { id: 4n, before: to(TARGET), after: null },
    ];
    assert.deepEqual(relationListsAfter([{ kind: IN, target: TARGET, sources: [4n, 3n, 2n] }], written), [
        { kind: IN, target: TARGET, sources: [3n, 2n, 1n] },
        { kind: IN, target: 8n, sources: [2n] },
    ]);
});

test('a file has the lists of two entries or more, by uid', () => {
    const uids = new Map([[1n, 0], [2n, 1], [TARGET, 'a']]);
    const lists = [
        { kind: IN, target: TARGET, sources: [2n, 1n] },
        { kind: 2, target: TARGET, sources: [2n, 55n] },
        { kind: IN, target: 55n, sources: [2n, 1n] },
    ];
    const order = relationOrderForFile(lists, id => uids.get(id));
    assert.deepEqual(order, [{ kind: IN, target: 'a', entries: [1, 0] }]);
    assert.ok(isRelationOrder(order));
    assert.ok(!isRelationOrder([{ kind: IN, target: 'a' }]));
    assert.ok(!isRelationOrder('ab'));
});

test('a lorebook written from what another gives has its relations in the same order', async () => {
    const dir = fs.mkdtempSync(path.join(testTmpdir(), 'st-relation-order-test-'));
    const store = await testEngine().Store.open(dir);
    let change = 1n;
    /** @param {bigint} id @param {string} field @param {unknown} value */
    const set = (id, field, value) => ({ kind: 'histSet', entity: id, field, value: JSON.stringify(value), json: true, id: change++, time: 0 });
    /**
     * Entries `book * 100 + uid`, their places 50 above.
     * @param {bigint} book
     * @param {Map<string, unknown[]>} relations by uid, to places
     */
    const lorebook = (book, relations) => [
        { kind: 'entityCreate', entity: book, type: 3, key: `lore${book}`, added: 0 },
        { kind: 'jsonValue', entity: book, field: 41, json: '' },
        { kind: 'textValue', entity: book, field: '\x01relationKind:1', text: 'in' },
        ...[...relations].flatMap(([uid, list], i) => {
            const entry = book * 100n + BigInt(uid);
            return [
                { kind: 'entityCreate', entity: entry, type: 4, key: String(entry), added: 0 },
                set(entry + 50n, '\x01place', { entry: String(entry), position: i }),
                ...(list.length > 0 ? [set(entry + 50n, '\x01relations', list)] : []),
                { kind: 'entityCreate', entity: entry + 50n, type: 5, key: `${book}:${uid}`, added: 0 },
            ];
        }),
    ];
    const to = (/** @type {bigint} */ target) => [{ kind: IN, targetEntry: String(target) }];
    await store.commit(lorebook(1n, new Map([['0', []], ['1', to(150n)], ['2', to(150n)], ['3', to(150n)], ['4', to(150n)]])));
    await store.commit([
        { kind: 'relationPlace', place: 154n, relationKind: IN, target: 150n, first: true },
        { kind: 'relationPlace', place: 151n, relationKind: IN, target: 150n, first: false, after: 153n },
    ]);
    const read = (/** @type {string} */ key) => {
        const book = store.worldBookSync(key);
        const uids = new Map(book.entries.map((/** @type {any} */ e) => [e.place, Number(e.key)]));
        return { book, order: relationOrderForFile(book.relationOrders, id => uids.get(id)) };
    };
    const { book, order } = read('lore1');
    assert.deepEqual(order, [{ kind: IN, target: 0, entries: [4, 2, 3, 1] }]);

    const relations = new Map(book.entries.map((/** @type {any} */ e) => [e.key, e.relations ? to(250n) : []]));
    const written = [...relations].map(([uid, after]) => ({ id: 250n + BigInt(uid), before: [], after }));
    const [list] = relationListsAfter([], written);
    await store.commit([...lorebook(2n, relations), ...relationPlaces(list, order[0].entries.map(uid => 250n + BigInt(uid)))]);
    assert.deepEqual(read('lore2').order, order);

    const { lists, next } = await store.worldQuery('worldbuildingRelationOrders', { book: 2n, limit: 100 });
    assert.deepEqual([lists, next], [[{ kind: IN, target: 250n, sources: [254n, 252n, 253n, 251n] }], null]);
    assert.deepEqual(relationPlaces(relationListsAfter(lists, written.map(w => ({ ...w, before: w.after })))[0], lists[0].sources), []);
    await store.close();
    fs.rmSync(dir, { recursive: true, force: true });
});
