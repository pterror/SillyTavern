import assert from 'node:assert/strict';
import { afterAll, test } from 'bun:test';

const { lorebookLibrary, readBook, writeBook } = await import('./test-lorebooks.js');
const { lib, placesOf: idsOf, close } = await lorebookLibrary('st-overview-test-');

const IN = 1;
const OWES = 2;
const KINDS = [{ id: IN, name: 'in' }, { id: OWES, name: 'owes' }];
const LAYOUT = { regionColumns: [2], regionRows: [2], cardTextCharacters: 100 };

const entry = (uid, displayIndex, relations) => ({
    uid,
    key: [`name ${uid}`],
    comment: `entry ${uid}`,
    content: `about ${uid}`,
    displayIndex,
    ...(relations ? { extensions: { relations } } : {}),
});

/**
 * @param {{ occurrence: string, region?: any[], cell: string, alreadyOpenAbove?: boolean, groupingKindRelationsTargetingRegionEntryHidden?: number }} item
 * @param {string[]} out
 */
function outline(item, out) {
    out.push(item.cell === 'overflowTile' ? `${item.occurrence}=${item.groupingKindRelationsTargetingRegionEntryHidden}` : item.alreadyOpenAbove ? `${item.occurrence}!` : item.occurrence);
    for (const c of item.region ?? []) outline(c, out);
}

const remove = async (book, uid) => {
    const removed = await lib.books.removeEntry(book, (await idsOf(book)).get(uid), 'delete');
    assert.ok(typeof removed === 'object');
    return removed;
};
const edit = async (book, uid, change) => assert.ok(typeof await lib.books.editEntryById(book, (await idsOf(book)).get(uid), entry => ({ ...entry, ...change })) === 'object');

const overview = (book, groupBy) => lib.store.worldQuery('worldbuildingOverview', { book, groupBy, firstRank: 0, endRank: 20, stepLandedOn: null, ...LAYOUT });

test('groups the overview by relation kinds and round-trips them', async () => {
    const entries = [
        entry(1, 0),
        entry(2, 1, [{ kind: IN, target: 1 }]),
        entry(3, 2, [{ kind: IN, target: 1 }, { kind: OWES, target: 2, weak: true }]),
        entry(4, 3, [{ kind: IN, target: 77 }, { kind: 9, target: 1 }]),
    ];
    const relationOrder = [{ kind: IN, target: 1, entries: [3, 2] }];
    await writeBook(lib.books, 'World', { relationKinds: KINDS, relationOrder, entries: Object.fromEntries(entries.map(e => [e.uid, e])) });
    const found = await lib.books.find('World');
    assert.ok(found);
    const ids = await idsOf(found.id);
    const view = await overview(found.id, IN);
    assert.equal(view.topLevelCount, 2);
    const keys = [];
    for (const item of view.entries) outline(item, keys);
    const [a, b, c, d] = [1, 2, 3, 4].map(uid => String(ids.get(uid)));
    assert.deepEqual(keys, [a, `${a}/${c}`, `${a}/${b}`, d]);
    assert.deepEqual(view.entries[0].region[0].relations.map(r => [r.kind, r.kindName, r.targetKey, r.targetEntry, r.target, r.weak]), [
        ['1', 'in', '1', a, { thing: a, text: 'entry 1', labelKind: 'title' }, false],
        ['2', 'owes', '2', b, { thing: b, text: 'entry 2', labelKind: 'title' }, true],
    ]);
    assert.deepEqual(view.entries[0].keys, ['name 1']);

    const stepped = await lib.store.worldQuery('worldbuildingStep', { book: found.id, groupBy: IN, from: `${a}/${b}`, by: 1, regionColumns: [2], regionRows: [2] });
    assert.deepEqual(stepped, { occurrence: d, topLevelRank: 1 });

    const back = await readBook(lib.books, 'World');
    assert.deepEqual(back.relationKinds, KINDS);
    assert.deepEqual(back.relationOrder, relationOrder);
    const again = await writeBook(lib.books, 'World', back);
    assert.equal(typeof again === 'object' && again.records, 0, 'writing back what was read changes nothing');
    assert.deepEqual(back.entries[3].extensions.relations, entries[2].extensions.relations);
    assert.deepEqual(back.entries[4].extensions?.relations ?? [], [], 'relations to missing entry or kind omitted');
    assert.deepEqual(await lib.books.relationKinds(found.id), KINDS);
});

test('derives entry names from marked keys in key order', async () => {
    const named = { uid: 1, key: ['Varro', 'Ilse', 'lamp'], comment: '', content: 'Ilse Varro keeps the lamp.', displayIndex: 0, extensions: { names: ['Ilse', 'nobody', 'Varro', 'Ilse'] } };
    const odd = { uid: 2, key: ['x'], comment: '', content: 'Second line\nfirst', displayIndex: 1, extensions: { names: { by: 'another tool' } } };
    await writeBook(lib.books, 'Names', { entries: { 1: named, 2: odd } });
    let worldFile = await readBook(lib.books, 'Names');
    assert.deepEqual(worldFile.entries[1].extensions.names, ['Varro', 'Ilse']);
    assert.deepEqual(worldFile.entries[2].extensions.names, { by: 'another tool' });
    const { id: book } = await lib.books.find('Names');
    let view = await overview(book, null);
    assert.deepEqual(view.entries.map(e => [e.names, e.label]), [
        [['Varro', 'Ilse'], { thing: view.entries[0].entry, text: 'Varro', labelKind: 'name' }],
        [[], { thing: view.entries[1].entry, text: 'Second line', labelKind: 'excerpt' }],
    ]);
    await edit(book, 1, { key: ['Ilse', 'lamp'], comment: 'Ilse' });
    worldFile = await readBook(lib.books, 'Names');
    assert.deepEqual(worldFile.entries[1].extensions.names, ['Ilse'], 'name removed with its key');
    view = await overview(book, null);
    assert.deepEqual(view.entries[0].label, { thing: view.entries[0].entry, text: 'Ilse', labelKind: 'name' });
    const { convertCharacterBook } = await import('./card-book-entries.js');
    const card = { entries: [{ id: 0, keys: ['Ilse', 'lamp'], content: 'x', extensions: { names: ['lamp', 'Ilse', 'gone'] }, enabled: true, insertion_order: 1 }] };
    await writeBook(lib.books, 'From card', convertCharacterBook(card));
    assert.deepEqual((await readBook(lib.books, 'From card')).entries[0].extensions.names, ['Ilse', 'lamp']);
});

test('writes several relation changes of an entry atomically', async () => {
    await writeBook(lib.books, 'Cells', { entries: Object.fromEntries([entry(1, 0), entry(2, 1), entry(3, 2)].map(e => [e.uid, e])) });
    const { id: book } = await lib.books.find('Cells');
    const kind = await lib.books.createRelationKind(book, 'in');
    const works = await lib.books.createRelationKind(book, 'works at');
    const ids = await idsOf(book);
    const [x, y, z] = [1, 2, 3].map(uid => ids.get(uid));
    const relationsOf = async () => (await readBook(lib.books, 'Cells')).entries[1].extensions?.relations?.map(r => [r.kind, r.target]) ?? [];
    const add = (k, target) => ({ change: 'add', entry: x, kind: k, target, after: null, before: null, weak: false });
    assert.deepEqual(await lib.books.changeRelations(book, [add(kind, y), add(works, z)], 100), { unreachableLoops: [] });
    assert.deepEqual(await relationsOf(), [[kind, 2], [works, 3]]);
    const moved = { change: 'move', entry: x, kind, target: y, newTarget: z, after: null, before: null };
    assert.deepEqual(await lib.books.changeRelations(book, [moved, add(works, z)], 100), { rejected: 'The entry already has that relation.' });
    assert.deepEqual(await relationsOf(), [[kind, 2], [works, 3]], 'refused second change: first not written');
});

test('applies relation actions and finds unheld loops', async () => {
    await writeBook(lib.books, 'Loops', { entries: Object.fromEntries([entry(1, 0), entry(2, 1), entry(3, 2)].map(e => [e.uid, e])) });
    const { id: book } = await lib.books.find('Loops');
    const kind = await lib.books.createRelationKind(book, 'in');
    assert.equal(kind, 1);
    assert.equal(await lib.books.createRelationKind(book, 'In'), 2, 'kind names are case-sensitive');
    assert.equal(await lib.books.renameRelationKind(book, 2, 'inside'), 'ok');
    assert.equal(await lib.books.renameRelationKind(book, 7, 'x'), 'no kind');
    const ids = await idsOf(book);
    const [x, y, z] = [1, 2, 3].map(uid => ids.get(uid));
    const add = (entry, target, weak = false) => lib.books.changeRelation(book, { change: 'add', entry, kind, target, after: null, before: null, weak }, 100);
    assert.deepEqual(await add(x, y), { unreachableLoops: [] });
    assert.deepEqual(await add(z, y), { unreachableLoops: [] });
    const loop = await add(y, x);
    assert.ok(typeof loop === 'object' && 'unreachableLoops' in loop);
    assert.deepEqual(loop.unreachableLoops.map(found => [found.entry, found.kind, new Set(found.entries)]), [[String(y), '1', new Set([String(x), String(y)])]]);
    assert.deepEqual(await add(y, x), { rejected: 'The entry already has that relation.' });
    assert.deepEqual(await lib.books.changeRelation(book, { change: 'add', entry: x, kind: 5, target: z, after: null, before: null, weak: false }, 100), { rejected: 'This world has no such relation kind.' });
    assert.deepEqual(await lib.books.changeRelation(book, { change: 'setWeak', entry: y, kind, target: x, weak: true }, 100), { unreachableLoops: [] });
    const view = await overview(book, kind);
    assert.deepEqual(view.entries.map(e => e.occurrence), [String(y)]);
    const keys = [];
    outline(view.entries[0], keys);
    assert.deepEqual(keys, [String(y), `${y}/${x}`, `${y}/${z}`]);
    const worldFile = await readBook(lib.books, 'Loops');
    assert.deepEqual(worldFile.relationKinds, [{ id: 1, name: 'in' }, { id: 2, name: 'inside' }]);
    assert.deepEqual(worldFile.entries[2].extensions.relations.map(r => [r.kind, r.target, r.weak ?? false]), [[1, 1, true]]);
    assert.equal(await lib.books.deleteRelationKind(book, kind), 'in use');
    assert.equal(await lib.books.deleteRelationKind(book, 2), 'ok');
    assert.equal(await lib.books.deleteRelationKind(book, 2), 'no kind');
    assert.deepEqual((await lib.books.relationKinds(book)).map(k => k.id), [1]);
});

test('reports entries held only by a loop in the write response', async () => {
    const loopOnly = [entry(1, 0, [{ kind: IN, target: 2 }]), entry(2, 1, [{ kind: IN, target: 1 }])];
    const imported = await writeBook(lib.books, 'Imported loop', { relationKinds: KINDS, entries: Object.fromEntries(loopOnly.map(e => [e.uid, e])) });
    assert.ok(typeof imported === 'object');
    assert.equal(imported.unreachableLoops.length, 1);
    assert.equal(imported.unreachableLoops[0].entries.length, 2);

    const held = [
        entry(1, 0, [{ kind: IN, target: 2 }, { kind: IN, target: 3 }]),
        entry(2, 1, [{ kind: IN, target: 1 }]),
        entry(3, 2),
    ];
    const written = await writeBook(lib.books, 'Held loop', { relationKinds: KINDS, entries: Object.fromEntries(held.map(e => [e.uid, e])) });
    assert.ok(typeof written === 'object');
    assert.deepEqual(written.unreachableLoops, []);
    const deleted = await remove(written.book, 3);
    assert.equal(deleted.unreachableLoops.length, 1, 'entry 1 lost relation to 3; held only by the loop');
});

test('disables relations to a deleted entry until restored', async () => {
    const entries = [
        entry(1, 0),
        entry(2, 1, [{ kind: IN, target: 1 }, { kind: OWES, target: 3 }]),
        entry(3, 2, [{ kind: IN, target: 1 }]),
    ];
    await writeBook(lib.books, 'Deletes', { relationKinds: KINDS, entries: Object.fromEntries(entries.map(e => [e.uid, e])) });
    const { id: book } = await lib.books.find('Deletes');
    const ids = await idsOf(book);
    await remove(book, 1);
    let worldFile = await readBook(lib.books, 'Deletes');
    const third = ids.get(3);
    assert.deepEqual(worldFile.entries[2].extensions.relations, [{ kind: OWES, target: 3 }], 'relation kept for deleted target: not in reads or export');
    assert.ok(!JSON.stringify(worldFile).includes('targetEntry'));
    const view = await overview(book, IN);
    assert.equal(view.topLevelCount, 2);
    assert.deepEqual(view.entries[0].relations.map(r => [r.targetDeleted, r.inUse]), [[true, false], [false, true]]);

    await edit(book, 2, { content: 'edited whole' });
    await writeBook(lib.books, 'Deletes', await readBook(lib.books, 'Deletes'));
    assert.deepEqual((await overview(book, IN)).entries[0].relations.map(r => [r.targetDeleted, r.inUse]), [[true, false], [false, true]], 'whole-entry and whole-world saves keep the kept relation');

    await remove(book, 3);
    const whole = await readBook(lib.books, 'Deletes');
    await writeBook(lib.books, 'Deletes', { ...whole, entries: { ...whole.entries, 3: entry(3, 9) } });
    assert.equal((await idsOf(book)).size, 2, 'an entry whose key one in the bin has gets another');
    assert.ok(typeof await lib.books.restoreIn(book, third) === 'object');
    await lib.books.jobs.settled();
    worldFile = await readBook(lib.books, 'Deletes');
    const restored = { uid: [...await idsOf(book)].find(([, place]) => place === third)?.[0] };
    assert.equal(restored.uid, 3);
    assert.deepEqual(worldFile.entries[restored.uid].extensions?.relations ?? [], [], 'its relation to deleted entry 1 stays hidden');
    assert.deepEqual(worldFile.entries[2].extensions.relations, [{ kind: OWES, target: Number(restored.uid) }], 'restored entry under new key, not the new entry under old key');

    assert.ok(typeof await lib.books.restoreIn(book, ids.get(1)) === 'object');
    await lib.books.jobs.settled();
    worldFile = await readBook(lib.books, 'Deletes');
    assert.deepEqual(worldFile.entries[2].extensions.relations.map(r => [r.kind, r.target]).sort(), [[IN, 1], [OWES, Number(restored.uid)]].sort());
    assert.deepEqual(worldFile.entries[restored.uid].extensions.relations, [{ kind: IN, target: 1 }]);
});

test('removes a kept relation only by its own removal', async () => {
    await writeBook(lib.books, 'Removing', { relationKinds: KINDS, entries: Object.fromEntries([entry(1, 0), entry(2, 1, [{ kind: IN, target: 1 }])].map(e => [e.uid, e])) });
    const { id: book } = await lib.books.find('Removing');
    const ids = await idsOf(book);
    await remove(book, 1);
    const removed = await lib.books.changeRelation(book, { change: 'remove', entry: /** @type {bigint} */ (ids.get(2)), kind: IN, target: /** @type {bigint} */ (ids.get(1)) }, 100);
    assert.deepEqual(removed, { unreachableLoops: [] });
    await lib.books.restoreIn(book, /** @type {bigint} */ (ids.get(1)));
    await lib.books.jobs.settled();
    assert.deepEqual((await readBook(lib.books, 'Removing')).entries[2].extensions?.relations ?? [], [], 'removed by its own action: stays removed');
});

test('deletes a heavily targeted entry at once and its relations in steps', async () => {
    const { RELATION_CHANGES_PER_STEP } = await import('../world-info-engine.js');
    const sources = RELATION_CHANGES_PER_STEP + 5;
    const entries = [entry(1, 0)];
    for (let uid = 2; uid < sources + 2; uid++) entries.push(entry(uid, uid, [{ kind: IN, target: 1 }]));
    await writeBook(lib.books, 'Large', { relationKinds: KINDS, entries: Object.fromEntries(entries.map(e => [e.uid, e])) });
    const { id: book } = await lib.books.find('Large');
    await remove(book, 1);
    await lib.books.jobs.settled();
    const after = await overview(book, IN);
    assert.equal(after.topLevelCount, sources);
    assert.ok(after.entries.every(cell => cell.cell === 'entry'));
});

test('pushes loops found by a deletion step to open tabs', async () => {
    const { RELATION_CHANGES_PER_STEP } = await import('../world-info-engine.js');
    const entries = [entry(1, 0), entry(2, 1, [{ kind: IN, target: 1 }, { kind: IN, target: 3 }]), entry(3, 2, [{ kind: IN, target: 2 }])];
    for (let uid = 4; uid < RELATION_CHANGES_PER_STEP + 5; uid++) entries.push(entry(uid, uid, [{ kind: IN, target: 1 }]));
    const relationOrder = [{ kind: IN, target: 1, entries: entries.map(e => e.uid).filter(uid => uid > 3).concat(2) }];
    await writeBook(lib.books, 'Looping', { relationKinds: KINDS, relationOrder, entries: Object.fromEntries(entries.map(e => [e.uid, e])) });
    const { id: book } = await lib.books.find('Looping');
    const ids = await idsOf(book);
    /** @type {bigint[]} */
    const pushed = [];
    const pushStep = lib.books.jobs.onStepDone;
    lib.books.jobs.onStepDone = world => pushed.push(world);
    const result = await remove(book, 1);
    assert.deepEqual(result.unreachableLoops, [], 'entry 2 still held by the deleted entry place when delete responds');
    await lib.books.jobs.settled();
    lib.books.jobs.onStepDone = pushStep;
    assert.ok(pushed.length > 0 && pushed.every(world => world === book), 'every step pushed for its world');
    const loops = lib.books.jobs.loopsLeft(book);
    assert.equal(loops.length, 1);
    assert.deepEqual(new Set(loops[0].entries), new Set([String(ids.get(2)), String(ids.get(3))]));
});

test('merges a relation kind into another', async () => {
    const entries = [
        entry(1, 0),
        entry(2, 1, [{ kind: OWES, target: 1, note: 'kept' }]),
        entry(3, 2, [{ kind: OWES, target: 1 }, { kind: IN, target: 1, weak: true }]),
    ];
    await writeBook(lib.books, 'Merging', { relationKinds: KINDS, entries: Object.fromEntries(entries.map(e => [e.uid, e])) });
    const { id: book } = await lib.books.find('Merging');
    assert.equal(await lib.books.mergeRelationKind(book, OWES, OWES), 'same kind');
    assert.equal(await lib.books.mergeRelationKind(book, OWES, IN), 'ok');
    assert.equal(await lib.books.mergeRelationKind(book, OWES, IN), 'being merged');
    await lib.books.jobs.settled();
    const worldFile = await readBook(lib.books, 'Merging');
    assert.deepEqual(worldFile.relationKinds, [{ id: IN, name: 'in' }]);
    assert.deepEqual(worldFile.entries[2].extensions.relations, [{ kind: IN, target: 1, note: 'kept' }]);
    assert.deepEqual(worldFile.entries[3].extensions.relations, [{ kind: IN, target: 1 }]);
});

test('drops relations when moving an entry to another world', async () => {
    const entries = [entry(1, 0, [{ kind: IN, target: 2 }]), entry(2, 1, [{ kind: IN, target: 1 }])];
    await writeBook(lib.books, 'From', { relationKinds: KINDS, entries: Object.fromEntries(entries.map(e => [e.uid, e])) });
    await writeBook(lib.books, 'To', { entries: {} });
    const [source, target] = [await lib.books.find('From'), await lib.books.find('To')];
    const moved = await lib.books.putIn(source.id, (await idsOf(source.id)).get(1), target.id, { takeOut: true });
    assert.ok(typeof moved === 'object' && 'entry' in moved);
    assert.deepEqual((await readBook(lib.books, 'To')).entries[0].extensions, {});
    const from = await readBook(lib.books, 'From');
    assert.deepEqual(Object.keys(from.entries), ['2']);
    assert.deepEqual(from.entries[2].extensions?.relations ?? [], [], 'kept for deleted target, hidden');
    const { id: fromBook } = await lib.books.find('From');
    assert.equal((await overview(fromBook, IN)).topLevelCount, 1);
});

test('reads incoming relations per kind in ranked sections', async () => {
    const entries = [
        entry(1, 0),
        entry(2, 1, [{ kind: IN, target: 1 }]),
        entry(3, 2, [{ kind: IN, target: 1 }]),
        entry(4, 3, [{ kind: OWES, target: 1 }, { kind: IN, target: 3 }]),
    ];
    await writeBook(lib.books, 'Pointed', { relationKinds: KINDS, relationOrder: [{ kind: IN, target: 1, entries: [3, 2] }], entries: Object.fromEntries(entries.map(e => [e.uid, e])) });
    const { id: book } = await lib.books.find('Pointed');
    const ids = await idsOf(book);
    const [a, b, c, d] = [1, 2, 3, 4].map(uid => String(ids.get(uid)));
    const read = loadedRanges => lib.store.worldQuery('worldbuildingBacklinks', { book, entry: ids.get(1), defaultEndRank: 10, maxCards: 100, loadedRanges, ...LAYOUT });
    const { sections } = await read([]);
    assert.deepEqual(sections.map(section => [section.kind, section.kindName, section.count, section.firstRank]), [['1', 'in', 2, 0], ['2', 'owes', 1, 0]]);
    const keys = [];
    for (const item of sections[0].entries) outline(item, keys);
    assert.deepEqual(keys, [`1@${a}/${c}`, `1@${a}/${c}/${d}`, `1@${a}/${b}`]);
    assert.deepEqual(sections[0].entries[0].label, { thing: c, text: 'entry 3', labelKind: 'title' });
    const narrowed = await read([{ kind: IN, firstRank: 1, endRank: 2, stepLandedOn: `1@${a}/${b}` }]);
    assert.deepEqual(narrowed.sections[0].entries.map(cell => [cell.occurrence, cell.topLevelRank]), [[`1@${a}/${b}`, 1]]);
    assert.deepEqual(narrowed.sections[0].stepLanding, { occurrence: `1@${a}/${b}`, topLevelRank: 1 });
    const stepped = await lib.store.worldQuery('worldbuildingStep', { book, entry: ids.get(1), groupBy: IN, from: `1@${a}/${c}`, by: 2, regionColumns: [2], regionRows: [2] });
    assert.deepEqual(stepped, { occurrence: `1@${a}/${b}`, topLevelRank: 1 });
    assert.equal(await lib.store.worldQuery('worldbuildingBacklinks', { book, entry: 999_999n, defaultEndRank: 10, maxCards: 100, loadedRanges: [], ...LAYOUT }), null);
});

afterAll(async () => {
    await close();
});
