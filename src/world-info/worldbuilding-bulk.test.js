import assert from 'node:assert/strict';
import { afterAll, test } from 'bun:test';

import { SELECTION_WALK_STEPS as WALK } from '@st/worldbuilding/protocol';

const { lorebookLibrary, readBook, writeBook } = await import('./test-lorebooks.js');
const { RELATION_CHANGES_PER_STEP } = await import('../world-info-engine.js');
const { lib, placesOf, close } = await lorebookLibrary('st-worldbuilding-bulk-test-');

const IN = 1;
const KINDS = [{ id: IN, name: 'in' }];
const LOOPS = 12_000;

const entry = (uid, content, relations) => ({
    uid,
    key: [`name ${uid}`],
    comment: '',
    content,
    displayIndex: uid,
    ...(relations ? { extensions: { relations } } : {}),
});

const write = async (name, entries) => {
    await writeBook(lib.books, name, { relationKinds: KINDS, entries: Object.fromEntries(entries.map(e => [e.uid, e])) });
    const { id: book } = await lib.books.find(name);
    const ids = await placesOf(book);
    return { book, id: (/** @type {number} */ uid) => String(ids.get(uid)) };
};

const entriesOf = async name => (await readBook(lib.books, name)).entries;

const targetsOf = (stored, uid) => (stored[uid]?.extensions?.relations ?? []).map(relation => `${relation.kind}:${relation.target}`).sort();

test('sets over a filter in one chunk then a job', async () => {
    const count = RELATION_CHANGES_PER_STEP + 5;
    const lamps = Array.from({ length: count }, (_, i) => entry(i, `the lamp keeper ${i}`));
    const others = [0, 1, 2].map(i => entry(count + i, `a quiet harbour ${i}`));
    const { book, id } = await write('Lamps', [...lamps, ...others]);
    const selection = { selected: { query: 'lamp', chips: [] }, except: [id(3), id(count - 1)] };

    assert.deepEqual(await lib.books.selectionCount(book, selection, 1000, WALK), { matching: 1000, capped: true });
    assert.deepEqual(await lib.books.selectionCount(book, { ...selection, selected: { query: 'harbour', chips: [] } }, 1000, WALK), { matching: 3, capped: false });

    assert.deepEqual(await lib.books.startBulk(book, selection, { set: { order: 7, group: 'kept' } }, LOOPS, { user: 'u', session: 's' }), { unreachableLoops: [] });
    const running = await lib.books.bulkJobs(book);
    assert.deepEqual(running, [{ job: 1, action: { set: { order: 7, group: 'kept' } }, done: RELATION_CHANGES_PER_STEP - 1 }], 'first chunk done in request, minus its exception');
    await lib.books.jobs.settled();
    assert.deepEqual(await lib.books.bulkJobs(book), []);

    const stored = await entriesOf('Lamps');
    assert.equal(stored[0].order, 7);
    assert.equal(stored[0].group, 'kept');
    assert.equal(stored[count - 2].order, 7, 'job reached last chunk');
    assert.equal(stored[3].order, undefined, 'exception unchanged');
    assert.equal(stored[count - 1].order, undefined);
    assert.equal(stored[count].order, undefined, 'unmatched entry unchanged');
    assert.equal(Object.keys(await readBook(lib.books, 'Lamps')).some(field => field.includes('bulkJob')), false, 'job not in world file');
});

test('deletes the whole world except exceptions', async () => {
    const small = await write('Small', [1, 2, 3, 4, 5].map(uid => entry(uid, `entry ${uid}`)));
    const whole = { selected: { world: true }, except: [small.id(2), small.id(4)] };
    assert.deepEqual(await lib.books.selectionCount(small.book, whole, 1000, WALK), { matching: 3, capped: false });
    assert.deepEqual(await lib.books.startBulk(small.book, whole, { delete: true }, LOOPS), { unreachableLoops: [] });
    assert.deepEqual(await lib.books.bulkJobs(small.book), [], 'one-chunk selection leaves no job');
    assert.deepEqual(Object.keys(await entriesOf('Small')).sort(), ['2', '4']);

    const heavy = Math.floor(RELATION_CHANGES_PER_STEP * 0.6);
    const sources = Array.from({ length: 2 * heavy }, (_, i) => entry(10 + i, `source ${i}`, [{ kind: IN, target: i < heavy ? 1 : 2 }]));
    const hubs = await write('Hubs', [entry(1, 'hub one'), entry(2, 'hub two'), entry(3, 'plain'), ...sources]);
    const picked = { selected: { entries: [hubs.id(1), hubs.id(2), hubs.id(3)] }, except: [] };
    assert.deepEqual(await lib.books.startBulk(hubs.book, picked, { delete: true }, LOOPS), { unreachableLoops: [] });
    assert.deepEqual((await lib.books.bulkJobs(hubs.book)).map(job => job.done), [1], 'second hub relations fit one step with the first');
    await lib.books.jobs.settled();
    const left = await entriesOf('Hubs');
    assert.equal([1, 2, 3].some(uid => uid in left), false);
    assert.deepEqual(targetsOf(left, 10), [], 'source of deleted hub keeps no relation to it');
});

test('replaces relations with Move to and adds with Also put in', async () => {
    const { book, id } = await write('Places', [
        entry(1, 'A'),
        entry(2, 'B'),
        entry(3, 'C'),
        entry(4, 'D'),
        entry(5, 'X', [{ kind: IN, target: 1 }]),
        entry(6, 'Y', [{ kind: IN, target: 1 }, { kind: IN, target: 2, weak: true }]),
        entry(7, 'Z', [{ kind: IN, target: 3 }]),
    ]);
    const inA = { selected: { query: '', chips: [{ kind: String(IN), target: id(1), depth: 'directly' }] }, except: [] };
    assert.deepEqual(await lib.books.selectionCount(book, inA, 1000, WALK), { matching: 2, capped: false });
    assert.deepEqual(await lib.books.startBulk(book, inA, { moveTo: { kind: String(IN), target: id(3) } }, LOOPS), { unreachableLoops: [] });
    let stored = await entriesOf('Places');
    assert.deepEqual(targetsOf(stored, 5), ['1:3']);
    assert.deepEqual(targetsOf(stored, 6), ['1:3'], 'first relation of the kind moved to target, rest removed');
    assert.equal(stored[6].extensions.relations[0].weak, undefined);

    const picked = { selected: { entries: [id(7), id(4), id(3)] }, except: [] };
    assert.deepEqual(await lib.books.startBulk(book, picked, { alsoPutIn: { kind: String(IN), target: id(4) } }, LOOPS), { unreachableLoops: [] });
    stored = await entriesOf('Places');
    assert.deepEqual(targetsOf(stored, 7), ['1:3', '1:4']);
    assert.deepEqual(targetsOf(stored, 3), ['1:4']);
    assert.deepEqual(targetsOf(stored, 4), [], 'target never put in itself');

    const loop = await lib.books.startBulk(book, { selected: { entries: [id(4)] }, except: [] }, { moveTo: { kind: String(IN), target: id(3) } }, LOOPS);
    assert.ok('unreachableLoops' in loop && loop.unreachableLoops.some(found => found.entries.includes(id(3)) && found.entries.includes(id(4))), 'C and D hold only each other');

    assert.deepEqual(await lib.books.startBulk(book, picked, { moveTo: { kind: String(IN), target: '999999' } }, LOOPS), { rejected: 'The target isn\'t an entry of this world.' });
    assert.deepEqual(await lib.books.startBulk(book, picked, { alsoPutIn: { kind: '9', target: id(1) } }, LOOPS), { rejected: 'This world has no such relation kind.' });
});

test('reports loops from job steps and resumes on store open', async () => {
    const count = RELATION_CHANGES_PER_STEP + 3;
    const { book, id } = await write('Ring', [
        entry(1, 'the ring', [{ kind: IN, target: 2 }]),
        ...Array.from({ length: count }, (_, i) => entry(10 + i, `bead ${i}`)),
        entry(2, 'the clasp'),
    ]);
    const first = await lib.books.startBulk(book, { selected: { world: true }, except: [id(1)] }, { moveTo: { kind: String(IN), target: id(1) } }, LOOPS);
    assert.ok('unreachableLoops' in first);
    await lib.books.jobs.settled();
    const stored = await entriesOf('Ring');
    assert.deepEqual(targetsOf(stored, 10 + count - 1), ['1:1']);
    const loops = [...first.unreachableLoops, ...lib.books.jobs.loopsLeft(book)];
    assert.ok(loops.some(found => found.entries.includes(id(2)) && found.entries.includes(id(1))), 'clasp moved into ring inside it: held only by the loop');

    const resumed = await write('Resumed', [1, 2, 3].map(uid => entry(uid, `bead ${uid}`)));
    const state = { action: { set: { order: 3 } }, selected: { world: true }, except: [resumed.id(2)], actor: null };
    await lib.store.commit([
        { kind: 'textValue', entity: resumed.book, field: '\u0001bulkJob:4', text: JSON.stringify(state) },
        { kind: 'textValue', entity: resumed.book, field: '\u0001bulkJobCursor:4', text: JSON.stringify({ cursor: null, done: 0 }) },
    ]);
    assert.deepEqual(await lib.books.bulkJobs(resumed.book), [{ job: 4, action: { set: { order: 3 } }, done: 0 }]);
    const worldFile = await readBook(lib.books, 'Resumed');
    await writeBook(lib.books, 'Resumed', worldFile);
    assert.equal((await lib.books.bulkJobs(resumed.book)).length, 1, 'whole-world save keeps running job');
    await lib.books.jobs.resume();
    await lib.books.jobs.settled();
    const after = await entriesOf('Resumed');
    assert.deepEqual([after[1].order, after[2].order, after[3].order], [3, undefined, 3]);
    assert.deepEqual(await lib.books.bulkJobs(resumed.book), []);
});

afterAll(async () => {
    await close();
});

test('puts selected entries in another world without their relations', async () => {
    const count = RELATION_CHANGES_PER_STEP + 3;
    const from = await write('Shelf', [entry(0, 'the hub'), ...Array.from({ length: count }, (_, i) => entry(i + 1, `book ${i + 1}`, [{ kind: IN, target: 0 }]))]);
    const to = await write('Library', [entry(0, 'already here')]);
    const all = { selected: { world: true }, except: [from.id(0)] };

    assert.deepEqual(await lib.books.startBulk(from.book, all, { putIn: String(to.book) }, LOOPS), { unreachableLoops: [] });
    await lib.books.jobs.settled();
    const copied = await entriesOf('Library');
    assert.equal(Object.keys(copied).length, count + 1);
    assert.equal(Object.keys(await entriesOf('Shelf')).length, count + 1, 'they stay in the first world too');
    const contents = Object.values(copied).map(e => e.content);
    assert.ok(contents.includes('book 1') && contents.includes(`book ${count}`));
    assert.equal(Object.values(copied).some(e => (e.extensions?.relations ?? []).length > 0), false, 'relations stay behind');
    assert.equal(new Set(Object.keys(copied)).size, count + 1, 'each has its own key there');

    const some = { selected: { entries: [from.id(1), from.id(2)] }, except: [] };
    assert.deepEqual(await lib.books.startBulk(from.book, some, { moveToWorld: String(to.book) }, LOOPS), { unreachableLoops: [] });
    const left = await entriesOf('Shelf');
    assert.equal('1' in left || '2' in left, false, 'move removes entries from source world');
    assert.equal(Object.keys(await entriesOf('Library')).length, count + 1, 'they were there already');

    assert.deepEqual(await lib.books.startBulk(from.book, some, { moveToWorld: String(from.book) }, LOOPS), { rejected: 'The entries are already in that world.' });
});

test('inserts a duplicate after its entry', async () => {
    const w = await write('Twins', [entry(0, 'the hub'), entry(1, 'first', [{ kind: IN, target: 0 }]), entry(2, 'second')]);
    const made = await lib.books.duplicateIn(w.book, BigInt(w.id(1)), LOOPS);
    assert.ok(typeof made === 'object' && 'entry' in made);
    const stored = await entriesOf('Twins');
    const copy = stored[made.uid];
    assert.equal(copy.content, 'first');
    assert.deepEqual(copy.key, ['name 1']);
    assert.deepEqual(targetsOf(stored, Number(made.uid)), [`${IN}:0`]);
    const order = Object.values(stored).sort((a, b) => a.displayIndex - b.displayIndex).map(e => e.content);
    assert.deepEqual(order, ['the hub', 'first', 'first', 'second']);
});

test('fills empty titles from keys', async () => {
    const titled = { ...entry(1, 'one'), comment: 'Kept' };
    const untitled = { ...entry(2, 'two'), key: ['alpha', 'beta'] };
    const keyless = { ...entry(3, 'three'), key: [] };
    const w = await write('Titles', [titled, untitled, keyless]);
    assert.deepEqual(await lib.books.startBulk(w.book, { selected: { world: true }, except: [] }, { fillTitles: true }, LOOPS), { unreachableLoops: [] });
    const stored = await entriesOf('Titles');
    assert.equal(stored[1].comment, 'Kept');
    assert.equal(stored[2].comment, 'alpha, beta');
    assert.equal(stored[3].comment, '');
});

test('undoes a move of more entries than one step takes, also while it runs', async () => {
    const count = RELATION_CHANGES_PER_STEP * 2 + 5;
    const from = await write('Moved from', Array.from({ length: count }, (_, i) => entry(i, `entry ${i}`)));
    const to = await write('Moved to', [entry(0, 'own')]);
    const actor = { user: 'u', session: 'move-tab' };
    const counts = async () => [Object.keys(await entriesOf('Moved from')).length, Object.keys(await entriesOf('Moved to')).length];
    for (const wait of [true, false]) {
        const set = await lib.books.newDeleteSet();
        await lib.books.startBulk(from.book, { selected: { world: true }, except: [] }, { moveToWorld: String(to.book) }, LOOPS, actor, set);
        if (wait) {
            await lib.books.jobs.settled();
            assert.deepEqual(await counts(), [0, count + 1]);
        }
        await lib.books.restoreSet(from.book, set, actor);
        await lib.books.jobs.settled();
        assert.deepEqual(await counts(), [count, 1]);
    }
});

test('restores exactly what a delete took on undo', async () => {
    const count = RELATION_CHANGES_PER_STEP + 5;
    const shelf = await write('Undo', Array.from({ length: count + 3 }, (_, i) => entry(i, `entry ${i}`)));
    const tab = { user: 'u', session: 'undo-tab' };
    const del = async (selected, actor) => {
        const set = await lib.books.newDeleteSet();
        await lib.books.startBulk(shelf.book, { selected, except: [] }, { delete: true }, LOOPS, actor, set);
        return set;
    };
    const many = await del({ entries: Array.from({ length: count }, (_, i) => shelf.id(i)) }, tab);
    await lib.books.jobs.settled();
    const other = await del({ entries: [shelf.id(count)] }, { user: 'u', session: 'other-tab' });
    const single = await lib.books.newDeleteSet();
    await lib.books.removeEntry(shelf.book, BigInt(shelf.id(count + 1)), 'delete', tab, single);
    assert.deepEqual(Object.keys(await entriesOf('Undo')), [String(count + 2)]);

    const first = await lib.books.restoreSet(shelf.book, many, tab);
    assert.equal(/** @type {any} */ (first).restored, RELATION_CHANGES_PER_STEP, 'one chunk in request');
    await lib.books.jobs.settled();
    assert.equal(Object.keys(await entriesOf('Undo')).length, count + 1, 'rest as job, this delete only');
    assert.deepEqual(await lib.books.bulkJobs(shelf.book), [], 'restore not listed as bulk action');
    assert.deepEqual(await lib.books.restoreSet(shelf.book, many, tab), { restored: 0, unreachableLoops: [] }, 'once');
    assert.deepEqual(await lib.books.restoreSet(shelf.book, single, tab), { restored: 1, unreachableLoops: [] });
    assert.equal(String(count) in (await entriesOf('Undo')), false, 'other delete stays deleted');
    assert.deepEqual(await lib.books.restoreSet(shelf.book, other, tab), { restored: 1, unreachableLoops: [] });
});
