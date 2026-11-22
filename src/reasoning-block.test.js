import assert from 'node:assert/strict';
import { test } from 'node:test';

import { ReasoningType, reasoningOf, withReasoning } from '../public/scripts/reasoning-block.js';

test('reasoningOf: returns no block for empty, cleared or placeholder forms', () => {
    assert.equal(reasoningOf(undefined), null);
    assert.equal(reasoningOf({}), null);
    assert.equal(reasoningOf({ reasoning: '' }), null);
    assert.equal(reasoningOf({ reasoning: '​', reasoning_type: 'manual' }), null);
});

test('reasoningOf: returns no block for a hidden-reasoning duration', () => {
    assert.equal(reasoningOf({ reasoning: '', reasoning_type: ReasoningType.Model, reasoning_duration: 900 }), null);
});

test('reasoningOf: returns an empty block marked by its type', () => {
    for (const type of [ReasoningType.Parsed, ReasoningType.Manual, ReasoningType.Edited]) {
        assert.equal(reasoningOf({ reasoning: '', reasoning_type: type }), '');
    }
});

test('reasoningOf: returns a block for text of any type', () => {
    assert.equal(reasoningOf({ reasoning: 'plan' }), 'plan');
    assert.equal(reasoningOf({ reasoning: 'plan', reasoning_type: ReasoningType.Model }), 'plan');
});

test('withReasoning: round-trips each state', () => {
    for (const [value, type] of [[null, undefined], ['', ReasoningType.Manual], ['', ReasoningType.Model], ['plan', ReasoningType.Model], ['plan', ReasoningType.Parsed]]) {
        const extra = withReasoning({ api: 'x', reasoning: 'old', reasoning_type: 'parsed' }, value, type);
        assert.equal(reasoningOf(extra), value);
        assert.equal(extra.api, 'x');
        assert.equal(reasoningOf(JSON.parse(JSON.stringify(extra))), value, 'survives storage');
    }
});

test('withReasoning: writes the upstream cleared form on removal', () => {
    assert.deepEqual(withReasoning({ reasoning: 'plan', reasoning_type: 'parsed' }, null), { reasoning: '' });
});
