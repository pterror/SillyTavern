import assert from 'node:assert/strict';
import { afterAll, test } from 'bun:test';

const { lorebookLibrary, readBook, writeBook } = await import('./test-lorebooks.js');
const { RELATION_CHANGES_PER_STEP } = await import('../world-info-engine.js');
const { lib, placesOf, close } = await lorebookLibrary('st-name-suggestion-test-');

const imported = (count, extra = {}) => Object.fromEntries(Array.from({ length: count }, (_, i) => [i, {
    uid: i,
    key: [`Person ${i}`, `person-${i}`],
    comment: `Person ${i}`,
    content: `About person ${i}.`,
    displayIndex: i,
    ...extra,
}]));

const namesOf = async (name, uid) => (await readBook(lib.books, name)).entries[uid].extensions?.names;

test('suggests title keys as names for an imported book', async () => {
    const count = 2 * RELATION_CHANGES_PER_STEP + 3;
    await writeBook(lib.books, 'Imported', { entries: { ...imported(count), [count]: { uid: count, key: ['lamp'], comment: 'A lamp', content: '' } } });
    const { id: book } = await lib.books.find('Imported');
    const suggestion = await lib.books.nameSuggestion(book);
    assert.deepEqual({ ...suggestion, example: suggestion.example?.text }, { state: null, namedEntries: 0, suggestedEntries: count, marks: 0, example: 'Person 0' });

    assert.equal(await lib.books.undoMarkTitleKeysAsNames(book).then(done => typeof done === 'object' && done.rejected), 'Nothing to undo.');
    assert.equal(await lib.books.markTitleKeysAsNames(book), 'ok');
    const right = await lib.books.nameSuggestion(book);
    assert.equal(right.state, 'marking', 'response precedes the rest of the job');
    assert.equal(right.marks, RELATION_CHANGES_PER_STEP, 'first chunk marked in the request');
    assert.equal(await lib.books.markTitleKeysAsNames(book).then(done => typeof done === 'object' && done.rejected), 'No names to mark in this world.');
    await lib.books.jobs.settled();
    const done = await lib.books.nameSuggestion(book);
    assert.deepEqual({ ...done, example: done.example }, { state: 'done', namedEntries: count, suggestedEntries: 0, marks: count, example: null });
    assert.deepEqual(await namesOf('Imported', 5), ['Person 5']);
    assert.equal(await namesOf('Imported', count), undefined, 'entry without a title key unchanged');

    const worldFile = await readBook(lib.books, 'Imported');
    assert.equal(Object.keys(worldFile).some(field => field.includes('nameSuggestion')), false, 'suggestion not in world file');
    await writeBook(lib.books, 'Imported', { ...worldFile, name: 'Imported again' });
    assert.equal((await lib.books.nameSuggestion(book)).state, 'done', 'whole-world save keeps the suggestion');
});

test('undoes unchanged marks in chunks and restores the suggestion', async () => {
    const count = RELATION_CHANGES_PER_STEP + 2;
    await writeBook(lib.books, 'Undone', { entries: imported(count) });
    const { id: book } = await lib.books.find('Undone');
    assert.equal(await lib.books.markTitleKeysAsNames(book), 'ok');
    await lib.books.jobs.settled();
    const entry = (await readBook(lib.books, 'Undone')).entries[1];
    await lib.books.editEntryById(book, (await placesOf(book)).get(1), () => ({ ...entry, extensions: { ...entry.extensions, names: ['Person 1', 'person-1'] } }));
    assert.equal(await lib.books.undoMarkTitleKeysAsNames(book), 'ok');
    await lib.books.jobs.settled();
    assert.deepEqual(await namesOf('Undone', 1), ['Person 1', 'person-1'], 'author names kept');
    assert.deepEqual(await namesOf('Undone', 0), []);
    assert.deepEqual(await namesOf('Undone', count - 1), []);
    const back = await lib.books.nameSuggestion(book);
    assert.deepEqual([back.state, back.namedEntries, back.suggestedEntries, back.marks], [null, 1, count - 1, 0]);
});

test('resumes a job found on store open', async () => {
    await writeBook(lib.books, 'Resumed', { entries: imported(3) });
    const { id: book } = await lib.books.find('Resumed');
    await lib.store.commit([{ kind: 'textValue', entity: book, field: '\u0001nameSuggestion', text: 'marking' }]);
    await lib.books.jobs.resume();
    await lib.books.jobs.settled();
    const resumed = await lib.books.nameSuggestion(book);
    assert.deepEqual([resumed.state, resumed.namedEntries, resumed.marks], ['done', 3, 3]);

    await writeBook(lib.books, 'Left', { entries: imported(2) });
    const { id: left } = await lib.books.find('Left');
    assert.equal(await lib.books.declineNameSuggestion(left), 'ok');
    assert.equal((await lib.books.nameSuggestion(left)).state, 'declined');
    assert.equal(await lib.books.markTitleKeysAsNames(left).then(done => typeof done === 'object' && done.rejected), 'No names to mark in this world.');
});

afterAll(async () => {
    await close();
});
