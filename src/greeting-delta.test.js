import assert from 'node:assert/strict';
import { test } from 'node:test';
import { greetingDeltaSnapshot } from '../public/scripts/greeting-delta.js';
import { greetingOperation, hashGreetingText } from './greeting-ops.js';

const model = { greetings: [{ id: 2, text: 'a' }, { id: 5, text: 'b' }, { id: 8, text: 'c' }], defaultId: 5, nextId: 9 };
for (const change of [
    { op: 'add', text: 'new', position: 1, expectedLength: 3 },
    { op: 'add', text: 'append' },
    { op: 'delete', id: 5, hash: hashGreetingText('b') },
    { op: 'move', id: 2, hash: hashGreetingText('a'), target: 8, targetHash: hashGreetingText('c'), side: 'after' },
    { op: 'move', id: 8, hash: hashGreetingText('c'), target: 2, targetHash: hashGreetingText('a'), side: 'before' },
    { op: 'default', id: 8, hash: hashGreetingText('c') },
    { op: 'undefault', id: 5, hash: hashGreetingText('b') },
]) test(`matches the saved model after a structural delta: ${JSON.stringify(change)}`, () => {
    const result = greetingOperation(change)(model);
    assert.equal(result.ok, true);
    const defaultPosition = result.model.greetings.findIndex(g => g.id === result.model.defaultId);
    const payload = { base_revision: '10', revision: '11', delta: { ...change, id: result.id ?? change.id,
        ...(change.op === 'add' ? { position: result.position, hash: hashGreetingText(change.text) } : {}),
        default_position: defaultPosition < 0 ? null : defaultPosition } };
    const card = { ids: model.greetings.map(g => g.id), texts: model.greetings.map(g => g.text), hashes: model.greetings.map(g => hashGreetingText(g.text)), revision: '10' };
    const before = structuredClone(card);
    const snapshot = greetingDeltaSnapshot(card, payload);
    assert.deepEqual(snapshot.ids, result.model.greetings.map(g => g.id));
    assert.deepEqual(snapshot.greetings, result.model.greetings.map(g => g.text));
    assert.deepEqual(snapshot.hashes, result.model.greetings.map(g => hashGreetingText(g.text)));
    assert.equal(snapshot.default_position, payload.delta.default_position);
    assert.deepEqual(card, before);
    assert.equal(greetingDeltaSnapshot({ ...card, revision: '9' }, payload), null);
    assert.deepEqual(greetingDeltaSnapshot({ ids: snapshot.ids, texts: snapshot.greetings, hashes: snapshot.hashes, revision: '11' }, payload), snapshot);
});
