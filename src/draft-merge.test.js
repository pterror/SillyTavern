import assert from 'node:assert/strict';
import { test } from 'bun:test';

import { baseOf, draftAfterSend, mergeApart, mergeDraft, wordRuns } from './draft-merge.js';

test('mergeDraft applies save over draft changes', () => {
    assert.equal(mergeDraft('Hello', 'Hello world', 'Hey Hello'), 'Hey Hello world');
    assert.equal(mergeDraft('the cat sat', 'the dog sat', 'the cat sat down'), 'the dog sat down');
    assert.equal(mergeDraft('abc def', 'abc', 'abc def ghi'), 'abc ghi', 'later deletion kept');
    assert.equal(mergeDraft('x', 'x', 'y'), 'y');
    assert.equal(mergeDraft('x', 'y', 'x'), 'y');
});

test('mergeDraft: shared change once', () => {
    const once = mergeDraft('Hi', 'Hi', 'Hi there');
    assert.equal(mergeDraft('Hi', once, 'Hi there'), 'Hi there');
    const elsewhere = mergeDraft('Hi', 'Hi there', 'Oh, Hi');
    assert.equal(mergeDraft('Hi', elsewhere, 'Hi there'), 'Oh, Hi there');
    assert.equal(mergeDraft('Hi', 'Hi Kit. Also.', 'Hi Kit.'), 'Hi Kit. Also.', 'draft change inside a longer one');
});

test('mergeDraft: conflict keeps both, draft first', () => {
    assert.equal(mergeDraft('Hi', 'Hi friend', 'Hi there'), 'Hi friend there');
    assert.equal(mergeDraft('', 'x', 'y'), 'xy');
    assert.equal(mergeDraft('a b c', 'a B c', 'a β c'), 'a Bβ c');
});

test('mergeDraft: short texts', () => {
    assert.equal(mergeDraft('ok', 'ok!', 'so ok'), 'so ok!');
    assert.equal(mergeDraft('ab', 'b', 'abc'), 'bc');
    assert.equal(mergeDraft('a', 'ab', 'ca'), 'cab');
});

test('mergeDraft: never splits a code point', () => {
    assert.equal(mergeDraft('x 😀 y', 'x 😃 y', 'x 😀 y!'), 'x 😃 y!');
    const merged = mergeDraft('😀', '😃', '😄');
    assert.ok(!/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/.test(merged), merged);
    assert.ok(merged.includes('😃') && merged.includes('😄'), merged);
});

test('draftAfterSend removes sent text', () => {
    assert.equal(draftAfterSend('Hi Kit.', 'Hi Kit. Also.', 'Hi Kit.'), ' Also.');
    assert.equal(draftAfterSend('', ' Also.', 'Hi Kit.'), ' Also.', 'unsaved sent text');
    assert.equal(draftAfterSend('Hi', 'Hi', 'Hi there'), '');
});

test('baseOf: recovers base, rejects mismatches', () => {
    assert.equal(baseOf('Hey Hello', [{ from: 0, to: 0, insert: 'Hey ', deleted: '' }]), 'Hello');
    assert.equal(baseOf('one', [{ from: 0, to: 3, insert: 'one', deleted: 'two' }]), 'two');
    assert.equal(baseOf('a-c', [{ from: 1, to: 2, insert: '-', deleted: 'b' }, { from: 3, to: 5, insert: '', deleted: 'de' }]), 'abcde');
    assert.equal(baseOf('same', []), 'same');
    assert.equal(baseOf('abc', [{ from: 0, to: 1, insert: 'Z', deleted: 'a' }]), null, 'insert not in text');
    assert.equal(baseOf('abc', [{ from: 0, to: 2, insert: 'a', deleted: 'q' }]), null, 'deleted mismatch');
    assert.equal(baseOf('ab', [{ from: 1, to: 1, insert: 'b', deleted: '' }, { from: 0, to: 0, insert: 'a', deleted: '' }]), null, 'out of order');
    assert.equal(baseOf('ab', [{ from: 0, to: 0, insert: 'abc', deleted: '' }]), null, 'past end');
    assert.equal(baseOf('ab', 'ab'), null);
    assert.equal(baseOf(3, []), null);
    assert.equal(baseOf('ab', [{ from: -1, to: 0, insert: '', deleted: 'x' }]), null);
});

test('mergeApart: null on conflict', () => {
    assert.equal(mergeApart('the cat sat', 'the dog sat', 'the cat sat down'), 'the dog sat down');
    assert.equal(mergeApart('Hi', 'Hi there', 'Hi there'), 'Hi there', 'same change both sides');
    assert.equal(mergeApart('x', 'x', 'y'), 'y');
    assert.equal(mergeApart('x', 'y', 'x'), 'y');
    assert.equal(mergeApart('a b c', 'a B c', 'a β c'), null);
    assert.equal(mergeApart('Hi', 'Hi friend', 'Hi there'), null, 'conflict at one place');
    assert.equal(mergeApart('one two three', 'one 2 three', 'one two 3'), 'one 2 3', 'adjacent words don\'t conflict');
    assert.equal(mergeApart('one two three four', 'One two three four', 'one two three Four'), 'One two three Four');
});

test('wordRuns', () => {
    assert.deepEqual(wordRuns('the red cat sat', 'the blue cat sat down'), [
        { text: 'the ', in: 'both' },
        { text: 'red', in: 'from' },
        { text: 'blue', in: 'to' },
        { text: ' cat sat', in: 'both' },
        { text: ' down', in: 'to' },
    ]);
    assert.deepEqual(wordRuns('same', 'same'), [{ text: 'same', in: 'both' }]);
    assert.deepEqual(wordRuns('a\nb', 'a b').map(run => run.in), ['both', 'from', 'to', 'both']);
});
