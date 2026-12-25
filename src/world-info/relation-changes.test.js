import assert from 'node:assert/strict';
import { afterAll, test } from 'bun:test';

const { newBookRecords } = await import('../world-info-engine.js');
const { lorebookLibrary, writeBook } = await import('./test-lorebooks.js');
const { lib, placesOf, close } = await lorebookLibrary('st-relation-changes-test-');
afterAll(close);

const BOOK = 1000n;
const IN = 1;
const OWES = 2;
const HUB = 1200n;
const [A, B, C, D] = [1201n, 1202n, 1203n, 1204n];

/** `HUB` has every other place in it, and `C` and `D` also owe it. */
async function lorebook() {
    const ids = await lib.nextIds();
    const set = (/** @type {bigint} */ id, /** @type {string} */ field, /** @type {unknown} */ value) =>
        ({ kind: 'histSet', entity: id, field, value: JSON.stringify(value), json: true, id: ids.change++, time: 0 });
    /** @type {object[]} */
    const records = [
        ...newBookRecords(BOOK, 'lore'),
        { kind: 'jsonValue', entity: BOOK, field: 41, json: '' },
        { kind: 'textValue', entity: BOOK, field: `\x01relationKind:${IN}`, text: 'in' },
        { kind: 'textValue', entity: BOOK, field: `\x01relationKind:${OWES}`, text: 'owes' },
    ];
    [HUB, A, B, C, D].forEach((place, uid) => {
        const entry = place - 100n;
        const kinds = place === HUB ? [] : place === C || place === D ? [IN, OWES] : [IN];
        records.push(
            { kind: 'entityCreate', entity: entry, type: 4, key: String(entry), added: 0 },
            set(place, '\x01place', { entry: String(entry), position: uid }),
            ...(kinds.length > 0 ? [set(place, '\x01relations', kinds.map(kind => ({ kind, targetEntry: String(HUB) })))] : []),
            { kind: 'entityCreate', entity: place, type: 5, key: `${BOOK}:${uid}`, added: 0 },
        );
    });
    await lib.store.commit(records);
    lib.nextId = 2000n;
}

const orders = async () => Object.fromEntries((await lib.books.relationOrders(BOOK)).map(({ kind, sources }) => [kind, sources]));

test('relations are placed between others, and a merge puts what it brings last', async () => {
    await lorebook();
    assert.deepEqual(await orders(), { [IN]: [A, B, C, D], [OWES]: [C, D] });
    const change = (/** @type {any} */ edit) => lib.books.changeRelation(BOOK, { kind: IN, target: HUB, ...edit }, 100);

    assert.deepEqual(await change({ change: 'move', entry: D, newTarget: HUB, after: null, before: B }), { unreachableLoops: [] });
    assert.deepEqual((await orders())[IN], [A, D, B, C], 'moved within its list');
    await change({ change: 'move', entry: B, newTarget: HUB, after: null, before: A });
    assert.deepEqual((await orders())[IN], [B, A, D, C], 'moved to the front');
    await change({ change: 'remove', entry: C });
    await change({ change: 'remove', entry: A });
    await change({ change: 'add', entry: A, after: B, before: D, weak: false });
    assert.deepEqual((await orders())[IN], [B, A, D]);

    assert.equal(await lib.books.mergeRelationKind(BOOK, OWES, IN), 'ok');
    await lib.books.jobs.settled();
    assert.deepEqual(await orders(), { [IN]: [B, A, D, C] });
});

const related = (/** @type {number} */ uid, /** @type {number[]} */ targets) => ({ uid, key: [`k${uid}`], content: `c${uid}`, extensions: { relations: targets.map(target => ({ kind: IN, target })) } });
const FILE = {
    relationKinds: [{ id: IN, name: 'in' }],
    relationOrder: [{ kind: IN, target: 0, entries: [3, 1, 2] }],
    entries: { 0: related(0, []), 1: related(1, [0]), 2: related(2, [0]), 3: related(3, [0]), 4: related(4, []) },
};
const orderIn = async (/** @type {bigint} */ book) => /** @type {any} */ (await lib.books.read(book)).relationOrder;
const inHub = (/** @type {number[]} */ ...entries) => [{ kind: IN, target: 0, entries }];

test('files and cards carry the order of relations', async () => {
    const { book } = await writeBook(lib.books, 'Coast', FILE);
    assert.deepEqual(await orderIn(book), FILE.relationOrder);

    const copy = await lib.books.create('Coast copy', /** @type {any} */ (await lib.books.read(book)));
    assert.ok(typeof copy === 'object');
    assert.deepEqual(await orderIn(copy.book), FILE.relationOrder);

    const card = /** @type {any} */ (await lib.books.cardBook(book));
    const fromCard = await lib.books.addCardBook(JSON.parse(JSON.stringify(card)), 'From card', (_book, records) => lib.store.commit(records));
    assert.deepEqual(await orderIn(fromCard.book), FILE.relationOrder);

    const { 0: hub, 2: two, 3: three } = FILE.entries;
    await writeBook(lib.books, 'Coast', { ...FILE, relationOrder: inHub(2, 4, 3), entries: { 0: hub, 2: two, 3: three, 4: related(4, [0]) } });
    assert.deepEqual(await orderIn(book), inHub(2, 4, 3), 'written over a lorebook that has another order');
});

test('entries that change, or go and come back, keep their place among relations', async () => {
    const { book } = await writeBook(lib.books, 'Kept', FILE);
    const places = await placesOf(book);
    const place = /** @type {bigint} */ (places.get(1));
    await lib.books.editEntryById(book, place, entry => ({ ...entry, content: 'new' }));
    assert.deepEqual(await orderIn(book), inHub(3, 1, 2));
    await lib.books.removeEntry(book, place, 'delete');
    await lib.books.jobs.settled();
    assert.deepEqual(await orderIn(book), inHub(3, 2));
    await lib.books.restoreIn(book, place);
    await lib.books.jobs.settled();
    assert.deepEqual(await orderIn(book), inHub(3, 1, 2));
});

test('bulk edits put relations last and leave the others in order', async () => {
    const { book } = await writeBook(lib.books, 'Bulk', FILE);
    const places = await placesOf(book);
    const picked = (/** @type {number[]} */ ...uids) => ({ selected: { entries: uids.map(uid => String(places.get(uid))) }, except: [] });
    const to = (/** @type {number} */ uid) => ({ kind: String(IN), target: String(places.get(uid)) });
    const bulk = async (/** @type {any} */ selection, /** @type {any} */ action) => {
        assert.deepEqual(await lib.books.startBulk(book, selection, action, 100), { unreachableLoops: [] });
        await lib.books.jobs.settled();
    };
    await bulk(picked(4), { alsoPutIn: to(0) });
    assert.deepEqual(await orderIn(book), inHub(3, 1, 2, 4));
    await bulk(picked(3, 1), { set: { order: 7 } });
    assert.deepEqual(await orderIn(book), inHub(3, 1, 2, 4));
    await bulk(picked(3), { moveTo: to(4) });
    assert.deepEqual(await orderIn(book), inHub(1, 2, 4));
    await bulk(picked(3), { moveTo: to(0) });
    assert.deepEqual(await orderIn(book), inHub(1, 2, 4, 3));
});
