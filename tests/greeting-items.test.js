import { afterAll, beforeAll, describe, expect, test } from 'bun:test';

/** @type {Awaited<ReturnType<typeof import('./converted-user.fixture.js').emptyUser>>} */
let user;
/** @type {typeof import('../src/greeting-list.js')} */
let greetingList;

beforeAll(async () => {
    user = await (await import('./converted-user.fixture.js')).emptyUser('st-greeting-items-test-');
    globalThis.DATA_ROOT = user.dataRoot;
    greetingList = await import('../src/greeting-list.js');
});

afterAll(() => user.close());

/**
 * @param {string[]} greetings
 * @param {number | null} defaultIndex
 */
function cardJson(greetings, defaultIndex) {
    const card = { spec: 'chara_card_v2', spec_version: '2.0', name: 'G', data: { name: 'G', description: '', first_mes: '', alternate_greetings: [], extensions: {} } };
    greetingList.applyGreetingsModelToCard(card, { greetings, defaultIndex });
    return JSON.stringify(card);
}

/**
 * @param {string} avatar
 * @param {string[]} greetings
 * @param {number | null} defaultIndex
 * @param {import('../src/greeting-items.js').GreetingModel} [model]
 * @returns {Promise<any>} the stored model, each greeting without when its text was written (src/greeting-written.test.js)
 */
async function write(avatar, greetings, defaultIndex, model) {
    await user.store.lib.writeCard(user.directories, avatar, cardJson(greetings, defaultIndex), model ? { greetings: model } : {});
    const stored = await user.store.lib.greetingModel(avatar);
    return { ...stored, greetings: stored.greetings.map(({ id, text }) => ({ id, text })) };
}

describe('card greetings in the store', () => {
    test('numbers a new card\'s greetings in order', async () => {
        expect(await write('a.png', ['x', 'y', 'z'], 1)).toEqual({
            greetings: [{ id: 0, text: 'x' }, { id: 1, text: 'y' }, { id: 2, text: 'z' }], defaultId: 1, nextId: 3, defaultEpoch: 0,
        });
        const [card] = await user.store.lib.cards(['a.png']);
        expect(greetingList.cardToGreetingsModel(card)).toEqual({ greetings: ['x', 'y', 'z'], defaultIndex: 1 });
        expect(card.data.first_mes).toBe('y');
        expect(card.data.alternate_greetings).toEqual(['x', 'z']);
    });

    test('keeps ids when a whole card is rewritten', async () => {
        await write('b.png', ['x', 'y', 'z'], 0);
        expect(await write('b.png', ['z', 'new', 'x'], 2)).toEqual({
            greetings: [{ id: 2, text: 'z' }, { id: 3, text: 'new' }, { id: 0, text: 'x' }], defaultId: 0, nextId: 4, defaultEpoch: 0,
        });
    });

    test('keeps ids through edits and moves and never reuses one', async () => {
        const start = await write('c.png', ['x', 'y', 'z'], 0);
        const [x, y, z] = start.greetings;
        const moved = { greetings: [{ ...z, text: 'z edited' }, x, y], defaultId: y.id, nextId: start.nextId };
        expect(await write('c.png', ['z edited', 'x', 'y'], 2, moved)).toEqual({ ...moved, defaultEpoch: 1 });
        const without = { greetings: [{ ...z, text: 'z edited' }, x], defaultId: null, nextId: start.nextId };
        expect(await write('c.png', ['z edited', 'x'], null, without)).toEqual({ ...without, defaultEpoch: 1 });
        const added = await write('c.png', ['z edited', 'x', 'w'], null);
        expect(added.greetings.map(g => g.id)).toEqual([z.id, x.id, start.nextId]);
        const [card] = await user.store.lib.cards(['c.png']);
        expect(greetingList.cardToGreetingsModel(card)).toEqual({ greetings: ['z edited', 'x', 'w'], defaultIndex: null });
    });

    test('rejects given greetings that are not the card\'s', async () => {
        const start = await write('d.png', ['x'], 0);
        await expect(write('d.png', ['y'], 0, start)).rejects.toThrow('aren\'t the card\'s');
    });

    test('keeps every greeting through many moves', async () => {
        let model = await write('e.png', ['a', 'b', 'c', 'd', 'e'], null);
        for (let round = 0; round < 30; round++) {
            const greetings = [...model.greetings];
            const [moved] = greetings.splice(round % greetings.length, 1);
            greetings.splice((round * 3) % (greetings.length + 1), 0, moved);
            const next = { ...model, greetings };
            model = await write('e.png', greetings.map(g => g.text), null, next);
            expect(model).toEqual({ ...next, defaultEpoch: 0 });
        }
    });
});

describe('duplicate greetings', () => {
    test('keeps the first copy and moves the default to it', async () => {
        const card = JSON.parse(cardJson(['x', 'y', 'x', 'z'], 2));
        await user.store.lib.writeCard(user.directories, 'dupes.png', JSON.stringify(card));
        const model = await user.store.lib.greetingModel('dupes.png');
        expect(model.greetings.map(g => g.text)).toEqual(['x', 'y', 'z']);
        expect(model.greetings.find(g => g.id === model.defaultId)?.text).toBe('x');
        const [stored] = await user.store.lib.cards(['dupes.png']);
        expect(greetingList.cardToGreetingsModel(stored)).toEqual({ greetings: ['x', 'y', 'z'], defaultIndex: 0 });
    });

    test('rejects given greetings with duplicate text', async () => {
        await expect(write('dupes2.png', ['x', 'x'], 0, { greetings: [{ id: 0, text: 'x' }, { id: 1, text: 'x' }], defaultId: 0, nextId: 2 }))
            .rejects.toThrow(/same text twice|aren't the card's/);
    });
});

describe('overwriting a stored card', () => {
    /**
     * @param {string} avatar
     * @param {number} greeting
     * @returns {Promise<unknown>}
     */
    async function draftOf(avatar, greeting) {
        const entity = await user.store.lib.entity(0, avatar);
        return user.store.lib.store.chatQuery('draft', { tree: entity?.id, greeting });
    }

    test('keeps ids and drafts only for unchanged greetings', async () => {
        const { TYPE } = await import('../src/library-codes.js');
        const start = await write('replaced.png', ['x', 'y', 'z'], 0);
        const entity = await user.store.lib.entity(TYPE.character, 'replaced.png');
        for (const { id } of start.greetings) {
            await user.store.lib.store.commit([{ kind: 'draftValue', tree: entity?.id, greeting: id, text: `draft ${id}` }]);
        }

        const after = await write('replaced.png', ['z', 'n', 'x'], 1);

        expect(after.greetings).toEqual([{ id: 2, text: 'z' }, { id: 3, text: 'n' }, { id: 0, text: 'x' }]);
        expect(await draftOf('replaced.png', 0)).not.toBeNull();
        expect(await draftOf('replaced.png', 2)).not.toBeNull();
        expect(await draftOf('replaced.png', 1)).toBeNull();
        expect(await draftOf('replaced.png', 3)).toBeNull();
    });

    test.each([
        ['more', ['x', 'y', 'z', 'a', 'b']],
        ['different', ['p', 'q']],
        ['fewer', ['y']],
        ['none', []],
    ])('stores exactly the card\'s greetings given %s', async (what, greetings) => {
        await write(`all-${what}.png`, ['x', 'y', 'z'], 0);
        const after = await write(`all-${what}.png`, greetings, greetings.length ? 0 : null);
        expect(after.greetings.map(g => g.text)).toEqual(greetings);
        const [card] = await user.store.lib.cards([`all-${what}.png`]);
        expect(greetingList.cardToGreetingsModel(card).greetings).toEqual(greetings);
    });
});
