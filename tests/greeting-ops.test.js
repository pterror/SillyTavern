import { describe, test, expect } from '@jest/globals';
import * as ops from '../src/greeting-ops.js';

const { hashGreetingText } = ops;
const h = hashGreetingText;

/**
 * A card whose greetings have the given texts and ids (ids 0, 1, 2, … when none are given)
 * @param {string[]} texts
 * @param {number|null} defaultIndex
 * @param {number[]} [ids]
 */
const card = (texts, defaultIndex = 0, ids = texts.map((_, k) => k)) => ({
    greetings: texts.map((text, k) => ({ id: ids[k], text })),
    defaultId: defaultIndex === null ? null : ids[defaultIndex],
    nextId: Math.max(-1, ...ids) + 1,
});
const texts = result => result.model.greetings.map(g => g.text);
const ids = result => result.model.greetings.map(g => g.id);
const defaultText = result => result.model.greetings.find(g => g.id === result.model.defaultId)?.text ?? null;

const move = (model, from, side, to) => ops.opMove(
    model,
    from, h(model.greetings.find(g => g.id === from)?.text ?? ''),
    side,
    to, h(model.greetings.find(g => g.id === to)?.text ?? ''),
);

describe('opMove', () => {
    const abcde = () => card(['a', 'b', 'c', 'd', 'e'], null);

    test('moves before or after an anchor on either side of the source', () => {
        expect(texts(move(abcde(), 1, 'before', 3))).toEqual(['a', 'c', 'b', 'd', 'e']);
        expect(texts(move(abcde(), 1, 'after', 3))).toEqual(['a', 'c', 'd', 'b', 'e']);
        expect(texts(move(abcde(), 3, 'before', 1))).toEqual(['a', 'd', 'b', 'c', 'e']);
        expect(texts(move(abcde(), 3, 'after', 1))).toEqual(['a', 'b', 'd', 'c', 'e']);
        expect(texts(move(abcde(), 0, 'after', 4))).toEqual(['b', 'c', 'd', 'e', 'a']);
    });

    test('reports where the ends were', () => {
        expect(move(abcde(), 1, 'after', 3)).toMatchObject({ ok: true, sourcePosition: 1, targetPosition: 3 });
    });

    test('keeps the default on its greeting', () => {
        expect(defaultText(move(card(['a', 'b', 'c', 'd'], 1), 1, 'after', 3))).toBe('b');
        expect(defaultText(move(card(['a', 'b', 'c', 'd'], 2), 0, 'after', 3))).toBe('c');
    });

    test('resolves each end by its id wherever it is', () => {
        const moved = card(['c', 'a', 'b'], null, [2, 0, 1]);
        expect(texts(move(moved, 0, 'after', 2))).toEqual(['c', 'a', 'b']);
        expect(texts(move(moved, 2, 'after', 1))).toEqual(['a', 'b', 'c']);
    });

    test('rejects a deleted end or one whose text changed', () => {
        expect(ops.opMove(abcde(), 9, h('b'), 'after', 3, h('d'))).toEqual({ ok: false, reason: 'the greeting is gone' });
        expect(ops.opMove(abcde(), 1, h('x'), 'after', 3, h('d'))).toEqual({ ok: false, reason: 'the greeting changed since it was loaded' });
        expect(ops.opMove(abcde(), 1, h('b'), 'after', 9, h('d'))).toEqual({ ok: false, reason: 'the target greeting is gone' });
        expect(ops.opMove(abcde(), 1, h('b'), 'after', 3, h('x'))).toEqual({ ok: false, reason: 'the target greeting changed since it was loaded' });
    });

    test('never finds an end by its text', () => {
        expect(ops.opMove(abcde(), 0, h('b'), 'after', 3, h('d'))).toEqual({ ok: false, reason: 'the greeting changed since it was loaded' });
        expect(ops.opMove(abcde(), 1, h('b'), 'after', 4, h('d'))).toEqual({ ok: false, reason: 'the target greeting changed since it was loaded' });
    });

    test('rejects moving a greeting next to itself', () => {
        expect(move(abcde(), 2, 'before', 2)).toEqual({ ok: false, reason: 'cannot move a greeting next to itself' });
    });

    test('returns an equal model for a no-op placement', () => {
        const model = card(['a', 'b', 'c'], 1);
        expect(move(model, 1, 'before', 2).model).toEqual(model);
        expect(move(model, 1, 'after', 0).model).toEqual(model);
    });

    test('never mutates the input model', () => {
        const model = card(['a', 'b', 'c'], 0);
        move(model, 0, 'after', 2);
        expect(model).toEqual(card(['a', 'b', 'c'], 0));
    });
});

describe('opEdit', () => {
    const abc = () => card(['a', 'b', 'c'], 0);

    test('edits the greeting by id when its text matches', () => {
        expect(ops.opEdit(abc(), 1, h('b'), 'B')).toEqual({ ok: true, model: card(['a', 'B', 'c'], 0), position: 1, id: 1 });
    });

    test('finds the greeting by its id wherever it moved', () => {
        const result = ops.opEdit(card(['c', 'a', 'b'], 0, [2, 0, 1]), 1, h('b'), 'B');
        expect(texts(result)).toEqual(['c', 'a', 'B']);
        expect(result).toMatchObject({ position: 2, id: 1 });
    });

    test('keeps the default where it was', () => {
        expect(defaultText(ops.opEdit(card(['a', 'b', 'c'], 2), 1, h('b'), 'B'))).toBe('c');
    });

    test('rejects a deleted or changed greeting without matching by text', () => {
        expect(ops.opEdit(abc(), 7, h('b'), 'X')).toEqual({ ok: false, reason: 'the greeting is gone' });
        expect(ops.opEdit(abc(), 1, h('x'), 'X')).toEqual({ ok: false, reason: 'the greeting changed since it was loaded' });
        expect(ops.opEdit(abc(), 0, h('c'), 'C')).toEqual({ ok: false, reason: 'the greeting changed since it was loaded' });
    });

    test('rejects empty text', () => {
        expect(ops.opEdit(abc(), 1, h('b'), '')).toEqual({ ok: false, reason: 'refused to blank stored greeting text' });
    });

    test('never mutates the input model', () => {
        const model = abc();
        ops.opEdit(model, 2, h('c'), 'C');
        expect(model).toEqual(abc());
    });
});

describe('opDelete', () => {
    const abc = (defaultIndex = 0) => card(['a', 'b', 'c'], defaultIndex);

    test('deletes the greeting by id when its text matches', () => {
        expect(ops.opDelete(abc(), 1, h('b'))).toEqual({ ok: true, model: { ...card(['a', 'c'], 0, [0, 2]), nextId: 3 }, position: 1, id: 1 });
    });

    test('keeps the default on its greeting or clears it when deleted', () => {
        expect(defaultText(ops.opDelete(abc(2), 1, h('b')))).toBe('c');
        expect(ops.opDelete(abc(1), 1, h('b')).model.defaultId).toBeNull();
    });

    test('rejects a deleted or changed greeting without matching by text', () => {
        expect(ops.opDelete(abc(), 3, h('x'))).toEqual({ ok: false, reason: 'the greeting is gone' });
        expect(ops.opDelete(abc(), 1, h('x'))).toEqual({ ok: false, reason: 'the greeting changed since it was loaded' });
        expect(ops.opDelete(abc(), 0, h('c'))).toEqual({ ok: false, reason: 'the greeting changed since it was loaded' });
    });

    test('never mutates the input model', () => {
        const model = abc();
        ops.opDelete(model, 2, h('c'));
        expect(model).toEqual(abc());
    });
});

describe('opSetDefault', () => {
    const abc = () => card(['a', 'b', 'c'], 0);

    test('sets the greeting by id as default when its text matches', () => {
        expect(ops.opSetDefault(abc(), 1, h('b'))).toEqual({ ok: true, model: card(['a', 'b', 'c'], 1), position: 1, id: 1 });
    });

    test('makes no change for an already default greeting', () => {
        expect(ops.opSetDefault(abc(), 0, h('a')).model).toEqual(abc());
    });

    test('rejects a deleted or changed greeting without matching by text', () => {
        expect(ops.opSetDefault(abc(), 3, h('x'))).toEqual({ ok: false, reason: 'the greeting is gone' });
        expect(ops.opSetDefault(abc(), 1, h('x'))).toEqual({ ok: false, reason: 'the greeting changed since it was loaded' });
        expect(ops.opSetDefault(abc(), 1, h('c'))).toEqual({ ok: false, reason: 'the greeting changed since it was loaded' });
    });
});

describe('opUnsetDefault', () => {
    test('clears the default when it is the greeting by id with matching text', () => {
        expect(ops.opUnsetDefault(card(['a', 'b', 'c'], 1), 1, h('b'))).toEqual({ ok: true, model: card(['a', 'b', 'c'], null) });
    });

    test('rejects when the default is another greeting or its text changed', () => {
        expect(ops.opUnsetDefault(card(['a', 'b', 'c'], 2), 1, h('b'))).toEqual({ ok: false, reason: 'default greeting changed since it was loaded' });
        expect(ops.opUnsetDefault(card(['a', 'b', 'c'], 1), 1, h('x'))).toEqual({ ok: false, reason: 'default greeting changed since it was loaded' });
    });

    test('makes no change when there is no default', () => {
        expect(ops.opUnsetDefault(card(['a', 'b'], null), 1, h('b'))).toEqual({ ok: true, model: card(['a', 'b'], null) });
    });

    test('never mutates the input model', () => {
        const model = card(['a', 'b'], 1);
        ops.opUnsetDefault(model, 1, h('b'));
        expect(model).toEqual(card(['a', 'b'], 1));
    });
});

describe('a repeated edit', () => {
    test('succeeds when the greeting already has the new text', () => {
        const model = card(['a', 'X', 'c'], 0);
        expect(ops.opEdit(model, 1, h('b'), 'X')).toEqual({ ok: true, model, position: 1, id: 1 });
    });

    test('is rejected when only another greeting has the new text', () => {
        expect(ops.opEdit(card(['X', 'a', 'c'], 0), 1, h('b'), 'X')).toEqual({ ok: false, reason: 'the greeting changed since it was loaded' });
    });
});

describe('opAdd and opAppend', () => {
    test('appends after the last greeting and keeps the default', () => {
        expect(texts(ops.opAppend(card(['a', 'b'], 1), 'c'))).toEqual(['a', 'b', 'c']);
        expect(defaultText(ops.opAppend(card(['a', 'b'], 1), 'c'))).toBe('b');
    });

    test('makes the first greeting of an empty card its default', () => {
        expect(ops.opAdd(card([], null), 0, 0, 'Hi')).toEqual({ ok: true, model: card(['Hi'], 0), position: 0, id: 0 });
        expect(ops.opAppend(card([], null), 'Hi')).toEqual({ ok: true, model: card(['Hi'], 0), position: 0, id: 0 });
    });

    test('leaves the default in place for later greetings', () => {
        expect(defaultText(ops.opAdd(card(['a'], null), 0, 1, 'b'))).toBeNull();
        expect(defaultText(ops.opAdd(card(['a', 'b'], 1), 1, 2, 'c'))).toBe('b');
    });

    test('rejects empty text or a list that changed length', () => {
        expect(ops.opAppend(card(['a'], 0), '')).toEqual({ ok: false, reason: 'refused to add empty greeting text' });
        expect(ops.opAdd(card(['a'], 0), 1, 2, 'b')).toEqual({ ok: false, reason: 'greeting list length changed since it was loaded' });
    });

    test('never mutates the input model', () => {
        const model = card(['a'], 0);
        ops.opAppend(model, 'b');
        expect(model).toEqual(card(['a'], 0));
    });
});

describe('greeting ids', () => {
    const abc = () => card(['a', 'b', 'c'], 1, [4, 7, 9]);

    test('survive edits, moves and deletes of other greetings', () => {
        expect(ids(ops.opEdit({ ...abc(), nextId: 12 }, 7, h('b'), 'B'))).toEqual([4, 7, 9]);
        expect(ids(move(abc(), 4, 'after', 9))).toEqual([7, 9, 4]);
        expect(ids(ops.opDelete(abc(), 4, h('a')))).toEqual([7, 9]);
        const added = ops.opAdd({ ...abc(), nextId: 12 }, 1, 3, 'x');
        expect(ids(added)).toEqual([4, 12, 7, 9]);
        expect(added.id).toBe(12);
        expect(added.model.nextId).toBe(13);
    });

    test('keep the default on its greeting wherever it moves', () => {
        expect(move(abc(), 7, 'after', 9).model.defaultId).toBe(7);
        expect(ops.opAdd(abc(), 0, 3, 'x').model.defaultId).toBe(7);
        expect(ops.opDelete(abc(), 7, h('b')).model.defaultId).toBeNull();
        expect(ops.opSetDefault(abc(), 9, h('c')).model.defaultId).toBe(9);
    });
});

describe('unique greeting text', () => {
    const ab = () => card(['a', 'b'], 0, [3, 5]);

    test('rejects a change to another greeting\'s text and names it', () => {
        expect(ops.opAdd(ab(), 2, 2, 'a')).toEqual({ ok: false, reason: 'same as greeting 1', same: 0, sameId: 3 });
        expect(ops.opAppend(ab(), 'b')).toEqual({ ok: false, reason: 'same as greeting 2', same: 1, sameId: 5 });
        expect(ops.opEdit(ab(), 5, h('b'), 'a')).toEqual({ ok: false, reason: 'same as greeting 1', same: 0, sameId: 3 });
    });

    test('treats whitespace as different text', () => {
        expect(ops.opAppend(ab(), 'a ').ok).toBe(true);
        expect(ops.opEdit(ab(), 3, h('a'), 'a')).toEqual({ ok: true, model: ab(), position: 0, id: 3 });
    });
});

describe('greetingOperation', () => {
    test('names each existing greeting by its id', () => {
        const model = card(['a', 'b'], 0, [3, 5]);
        expect(texts(ops.greetingOperation({ op: 'edit', id: 5, hash: h('b'), text: 'B' })(model))).toEqual(['a', 'B']);
        expect(texts(ops.greetingOperation({ op: 'delete', id: 3, hash: h('a') })(model))).toEqual(['b']);
        expect(texts(ops.greetingOperation({ op: 'move', id: 3, hash: h('a'), side: 'after', target: 5, targetHash: h('b') })(model))).toEqual(['b', 'a']);
        expect(ops.greetingOperation({ op: 'default', id: 5, hash: h('b') })(model).model.defaultId).toBe(5);
        expect(ops.greetingOperation({ op: 'undefault', id: 3, hash: h('a') })(model).model.defaultId).toBeNull();
    });
});
