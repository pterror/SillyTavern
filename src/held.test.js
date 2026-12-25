import assert from 'node:assert/strict';
import { test } from 'bun:test';
import { linkedLorebook, lorebookValue, startOf, statementKey, statementsHeld } from './held.js';

test('a start is written the same way each time', () => {
    assert.deepEqual(startOf([{ character: 7n }, { character: '9', muted: true }]), [
        { key: 'present:7', value: '{"order":0}' }, { key: 'present:9', value: '{"order":1,"muted":true}' },
    ]);
});

test('a lorebook link reads back as its id, and nothing else does', () => {
    assert.equal(linkedLorebook(lorebookValue(12n)), 12n);
    assert.equal(linkedLorebook('"12"'), null);
    assert.equal(linkedLorebook(null), null);
});

test('statements of one setting share a key per aspect, others are told apart by what they match', () => {
    const name = { key: 'name', equals: 'temperature' };
    assert.equal(statementKey({ set: name, aspect: 'value', value: 1 }), statementKey({ set: { equals: 'temperature', key: 'name' }, aspect: 'value', value: 2 }));
    assert.notEqual(statementKey({ set: name, aspect: 'value', value: 1 }), statementKey({ set: name, aspect: 'order', value: [] }));
    assert.notEqual(statementKey({ set: { key: 'tags', contains: 'x' }, aspect: 'value', value: 1 }), statementKey({ set: { key: 'tags', equals: 'x' }, aspect: 'value', value: 1 }));
});

test('an unset key hides what is said above it, and a point says only its last word', async () => {
    const said = (/** @type {number | null} */ value) => (value === null ? null : JSON.stringify({ value }));
    const rows = [
        { field: 'stmt:value:a', json: said(3), message: 5n, change: 9n }, { field: 'stmt:value:a', json: said(2), message: 5n, change: 8n },
        { field: 'stmt:value:b', json: null, message: 4n, change: 7n }, { field: 'stmt:value:a', json: said(1), message: null, change: 1n },
        { field: 'stmt:value:b', json: said(0), message: null, change: 2n },
    ];
    const store = { chatQuery: async () => rows };
    assert.deepEqual((await statementsHeld(store, { tree: 1n, at: 5n })).map(each => each.value), [3, 1]);
});
