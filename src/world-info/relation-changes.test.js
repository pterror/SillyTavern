import assert from 'node:assert/strict';
import { afterAll, test } from 'bun:test';

const { emptyUser } = await import('../../tests/converted-user.fixture.js');
const user = await emptyUser('st-relation-changes-test-');
const { lib } = user.store;
afterAll(() => user.close());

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
        { kind: 'entityCreate', entity: BOOK, type: 3, key: 'lore', added: 0 },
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
