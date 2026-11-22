import assert from 'node:assert/strict';
import { after, test } from 'node:test';

const { emptyUser } = await import('../../tests/converted-user.fixture.js');
const { RELATION_CHANGES_PER_STEP } = await import('../world-info-engine.js');
const user = await emptyUser('st-name-suggestion-test-');
const lib = user.store.lib;

const imported = (count, extra = {}) => Object.fromEntries(Array.from({ length: count }, (_, i) => [i, {
    uid: i,
    key: [`Person ${i}`, `person-${i}`],
    comment: `Person ${i}`,
    content: `About person ${i}.`,
    displayIndex: i,
    ...extra,
}]));

const namesOf = async (name, uid) => (await lib.books.read(name)).entries[uid].extensions?.names;

test('suggests title keys as names for an imported book', async () => {
    const count = 2 * RELATION_CHANGES_PER_STEP + 3;
    await lib.books.write('Imported', { entries: { ...imported(count), [count]: { uid: count, key: ['lamp'], comment: 'A lamp', content: '' } } });
    const { id: book } = await lib.books.find('Imported');
    const suggestion = await lib.books.nameSuggestion(book);
    assert.deepEqual({ ...suggestion, example: suggestion.example?.text }, { state: null, namedEntries: 0, suggestedEntries: count, marks: 0, example: 'Person 0' });

    assert.equal(await lib.books.undoMarkTitleKeysAsNames(book).then(done => typeof done === 'object' && done.rejected), 'Nothing was marked to take back.');
    assert.equal(await lib.books.markTitleKeysAsNames(book), 'ok');
    const right = await lib.books.nameSuggestion(book);
    assert.equal(right.state, 'marking', 'the answer comes before the rest of the job');
    assert.equal(right.marks, RELATION_CHANGES_PER_STEP, 'the action marks the first chunk in its own request');
    assert.equal(await lib.books.markTitleKeysAsNames(book).then(done => typeof done === 'object' && done.rejected), 'This world offers no names to mark.');
    await lib.books.jobs.settled();
    const done = await lib.books.nameSuggestion(book);
    assert.deepEqual({ ...done, example: done.example }, { state: 'done', namedEntries: count, suggestedEntries: 0, marks: count, example: null });
    assert.deepEqual(await namesOf('Imported', 5), ['Person 5']);
    assert.equal(await namesOf('Imported', count), undefined, 'an entry with no key of its title is left as it was');

    const worldFile = await lib.books.read('Imported');
    assert.equal(Object.keys(worldFile).some(field => field.includes('nameSuggestion')), false, 'the offer is no part of the world file');
    await lib.books.write('Imported', { ...worldFile, name: 'Imported again' });
    assert.equal((await lib.books.nameSuggestion(book)).state, 'done', 'a whole-world save keeps the offer as it was');
});

test('undoes unchanged marks in chunks and restores the suggestion', async () => {
    const count = RELATION_CHANGES_PER_STEP + 2;
    await lib.books.write('Undone', { entries: imported(count) });
    const { id: book } = await lib.books.find('Undone');
    assert.equal(await lib.books.markTitleKeysAsNames(book), 'ok');
    await lib.books.jobs.settled();
    const entry = (await lib.books.read('Undone')).entries[1];
    await lib.books.editEntry('Undone', 1, { ...entry, extensions: { ...entry.extensions, names: ['Person 1', 'person-1'] } });
    assert.equal(await lib.books.undoMarkTitleKeysAsNames(book), 'ok');
    await lib.books.jobs.settled();
    assert.deepEqual(await namesOf('Undone', 1), ['Person 1', 'person-1'], 'the author\'s own names stay');
    assert.deepEqual(await namesOf('Undone', 0), []);
    assert.deepEqual(await namesOf('Undone', count - 1), []);
    const back = await lib.books.nameSuggestion(book);
    assert.deepEqual([back.state, back.namedEntries, back.suggestedEntries, back.marks], [null, 1, count - 1, 0]);
});

test('resumes a job found on store open', async () => {
    await lib.books.write('Resumed', { entries: imported(3) });
    const { id: book } = await lib.books.find('Resumed');
    await lib.store.commit([{ kind: 'textValue', entity: book, field: '\u0001nameSuggestion', text: 'marking' }]);
    await lib.books.jobs.resume();
    await lib.books.jobs.settled();
    const resumed = await lib.books.nameSuggestion(book);
    assert.deepEqual([resumed.state, resumed.namedEntries, resumed.marks], ['done', 3, 3]);

    await lib.books.write('Left', { entries: imported(2) });
    const { id: left } = await lib.books.find('Left');
    assert.equal(await lib.books.declineNameSuggestion(left), 'ok');
    assert.equal((await lib.books.nameSuggestion(left)).state, 'declined');
    assert.equal(await lib.books.markTitleKeysAsNames(left).then(done => typeof done === 'object' && done.rejected), 'This world offers no names to mark.');
});

after(async () => {
    await user.close();
    setImmediate(() => process.exit(0));
});
