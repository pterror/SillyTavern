import { afterAll, describe, expect, test } from 'bun:test';

import { linkListRecords } from '../character-links.js';
import { lorebookKey, lorebookValue, startOf } from '../held.js';
import { TYPE } from '../library-codes.js';
import { candidateTexts, resolveWorldInfoCandidates } from './candidate-resolution.js';
import { everyLorebook, lorebooksAt } from './lorebooks-at.js';
import { lorebookLibrary } from './test-lorebooks.js';

const { lib, lorebook, close } = await lorebookLibrary('lorebooks-at-');
afterAll(close);

let change = 1_000_000n;

/** @param {bigint[]} books */
async function character(books) {
    const id = lib.nextId++;
    await lib.store.commit([{ kind: 'entityCreate', entity: id, type: TYPE.character, key: `${id}.png`, added: 0 }, ...linkListRecords(id, [], books)]);
    return id;
}

/**
 * The start of a history.
 * @param {{ present?: { character: bigint, muted?: boolean }[], lorebooks?: bigint[] }} held
 */
async function start({ present = [], lorebooks = [] }) {
    const tree = lib.nextId++;
    const states = [...startOf(present), ...lorebooks.map(book => ({ key: lorebookKey(book), value: lorebookValue(book) }))];
    await lib.store.commit([
        { kind: 'entityCreate', entity: tree, type: TYPE.history, key: String(tree), added: 0 },
        ...states.map(({ key, value }) => ({ kind: 'stateChange', id: change++, tree, time: 0, author: 0, key, value })),
    ]);
    return { tree, at: null };
}

const only = async (/** @type {string} */ name) => (await lorebook(name, [{ key: [name], content: name, order: 1 }])).book;

const [selected, held, played, present, muted, speaker] = await Promise.all(['selected', 'held', 'played', 'present', 'muted', 'speaker'].map(only));

describe('the lorebooks read at a point', () => {
    test('are those held there, selected, of who is present and of the character the user plays', async () => {
        const [plays, here, silent, asked] = [await character([played]), await character([present]), await character([muted]), await character([speaker])];
        const point = await start({ present: [{ character: here }, { character: silent, muted: true }], lorebooks: [held] });
        expect(await lorebooksAt(lib, point, { selected: [String(selected), '999999', 'selected'], played: plays, speaker: asked }))
            .toEqual({ selected: [selected], held: [held], played: [played], present: [present, muted] });
    });

    test('are only the selected and played ones outside a chat', async () => {
        const plays = await character([played, held]);
        expect(await lorebooksAt(lib, null, { selected: [String(selected)], played: plays })).toEqual({ selected: [selected], held: [], played: [played, held], present: [] });
    });

    test('are each read once, whatever brings them', async () => {
        const here = await character([held, selected, present]);
        const point = await start({ present: [{ character: here }], lorebooks: [held] });
        const lorebooks = await lorebooksAt(lib, point, { selected: [String(selected)], played: here });
        expect(everyLorebook(lorebooks).sort()).toEqual([held, selected, present].sort());
    });

    test('leave out those in the bin, until they are back', async () => {
        const book = await only('binned');
        const point = await start({ lorebooks: [book] });
        await lib.books.delete(book);
        expect((await lorebooksAt(lib, point)).held).toEqual([]);
        await lib.books.undelete(book);
        expect((await lorebooksAt(lib, point)).held).toEqual([book]);
    });
});

describe('candidates', () => {
    const none = { selected: [], held: [], played: [], present: [] };

    test('come by order, those of the point and the user\'s character first', async () => {
        const at = async (/** @type {string} */ name, /** @type {number[]} */ orders) => (await lorebook(name, orders.map(order => ({ key: [`${name}${order}`], content: '', order })))).book;
        const lorebooks = { selected: [await at('s', [10, 20])], held: [await at('h', [1])], played: [await at('p', [2])], present: [await at('c', [15])] };
        const keys = async (/** @type {string} */ strategy) => (await resolveWorldInfoCandidates(lib, lorebooks, strategy)).map(entry => entry.key[0]);
        expect(await keys('evenly')).toEqual(['h1', 'p2', 's20', 'c15', 's10']);
        expect(await keys('character_first')).toEqual(['h1', 'p2', 'c15', 's20', 's10']);
        expect(await keys('global_first')).toEqual(['h1', 'p2', 's20', 's10', 'c15']);
    });

    test('have an entry of two lorebooks once, and its text only when asked, without its decorators', async () => {
        const first = await lorebook('one', [{ key: ['tower'], content: '@@activate\nIlse built it.', order: 3, sticky: 2 }]);
        const second = await lorebook('two', [first.entries[0], { key: ['sea'], content: 'Wide.', order: 1 }]);
        const candidates = await resolveWorldInfoCandidates(lib, { ...none, selected: [first.book, second.book] });
        expect(candidates.map(({ id, place, book }) => ({ id, place, book }))).toEqual([
            { id: String(first.entries[0]), place: String(first.places[0]), book: String(first.book) },
            { id: String(second.entries[1]), place: String(second.places[1]), book: String(second.book) },
        ]);
        expect(candidates[0]).toMatchObject({ decorators: ['@@activate'], sticky: 2 });
        expect(candidates.every(entry => entry.content === undefined)).toBe(true);
        expect(await candidateTexts(lib.store)(candidates)).toEqual(['Ilse built it.', 'Wide.']);
    });

    test('are all of a lorebook that takes several reads', async () => {
        const { book, entries } = await lorebook('many', Array.from({ length: 1203 }, (_, i) => ({ key: [`k${i}`], content: '', order: 0 })));
        const candidates = await resolveWorldInfoCandidates(lib, { ...none, held: [book] });
        expect(candidates.map(entry => entry.id)).toEqual(entries.map(String));
    });
});
