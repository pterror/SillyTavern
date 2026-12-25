import assert from 'node:assert/strict';
import { afterAll, test } from 'bun:test';

import { References } from './references.js';
import { lorebookLibrary } from './test-lorebooks.js';
import { LOOSE } from './test-globals.js';

const { lib, lorebook, close } = await lorebookLibrary('st-references-places-');
afterAll(close);
const references = new References(lib, { defaults: LOOSE });

test('an entry in two lorebooks is linked to and mentioned in each by its place there', async () => {
    const tower = { key: ['tower'], content: 'Ilse built it.', extensions: { names: ['tower'] } };
    const first = await lorebook('First', [tower, { key: ['road'], content: 'The road to the tower.' }]);
    const second = await lorebook('Second', [{ key: ['sea'], content: 'No tower in sight.' }, first.entries[0]]);

    const links = await references.links(first.book, first.places[1], 'The road to the tower.');
    assert.deepEqual(links, { links: [{ entry: first.places[0], from: 16, to: 21 }], complete: true });
    const elsewhere = await references.links(second.book, second.places[0], 'No tower in sight.');
    assert.deepEqual(elsewhere?.links.map(link => link.entry), [second.places[1]]);

    assert.deepEqual((await references.to(first.book, first.places[0]))?.references.map(r => r.entry), [first.places[1]]);
    assert.deepEqual((await references.to(second.book, second.places[1]))?.references.map(r => r.entry), [second.places[0]]);
    assert.equal(await references.to(second.book, first.places[0]), null, 'a place of another lorebook');
});

test('mentions of a name that no index finds are looked for in pages, each entry once', async () => {
    const entries = Array.from({ length: 25 }, (_, i) => ({ key: i === 0 ? ['!!!'] : [], content: i % 10 === 5 ? 'Run !!! now' : 'nothing' }));
    const { book, places } = await lorebook('Paged', entries);
    const found = [];
    const lookedThrough = [];
    let cursor;
    do {
        const page = await references.to(book, places[0], { cursor, checksAtMost: 7 });
        assert.ok(page);
        found.push(...page.references.map(r => r.entry));
        lookedThrough.push(page.lookedThrough);
        cursor = page.next ?? undefined;
    } while (cursor !== undefined);
    assert.deepEqual(found, [places[5], places[15]]);
    assert.deepEqual(lookedThrough, [7, 14, 21, 24]);
});
