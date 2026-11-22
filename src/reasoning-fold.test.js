import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
    createReasoningFoldState,
    isReasoningLimitReached,
    foldReasoningIntoMessage,
    removeReasoningPrefix,
} from './reasoning-fold.js';

test('isReasoningLimitReached: is reached when addToPrompts is false', () => {
    const state = createReasoningFoldState();
    assert.equal(isReasoningLimitReached(state, { addToPrompts: false, maxAdditions: 100 }), true);
});

test('isReasoningLimitReached: is not reached below max with addToPrompts true', () => {
    const state = { ...createReasoningFoldState(), counter: 1 };
    assert.equal(isReasoningLimitReached(state, { addToPrompts: true, maxAdditions: 3 }), false);
});

test('isReasoningLimitReached: is reached at or above max', () => {
    const state = { ...createReasoningFoldState(), counter: 3 };
    assert.equal(isReasoningLimitReached(state, { addToPrompts: true, maxAdditions: 3 }), true);
});

test('foldReasoningIntoMessage: returns content unchanged past the limit when !isPrefix', () => {
    const state = { ...createReasoningFoldState(), counter: 3 };
    const config = { addToPrompts: true, maxAdditions: 3, reasoningPrefix: 'P', reasoningSeparator: 'S', reasoningSuffix: 'X' };
    const result = foldReasoningIntoMessage(state, 'hello', 'some reasoning', false, null, config);
    assert.equal(result.content, 'hello');
    assert.equal(result.state.counter, 3);
    assert.equal(result.state, state);
});

test('foldReasoningIntoMessage: folds in past the limit when isPrefix', () => {
    const state = { ...createReasoningFoldState(), counter: 5 };
    const config = { addToPrompts: true, maxAdditions: 3, reasoningPrefix: '[', reasoningSeparator: '|', reasoningSuffix: ']' };
    assert.equal(isReasoningLimitReached(state, config), true);
    const result = foldReasoningIntoMessage(state, 'body', 'thinking', true, null, config);
    assert.equal(result.content, '[thinking]|body');
    assert.equal(result.state.counter, 6);
});

test('foldReasoningIntoMessage: returns content unchanged without a block', () => {
    const state = createReasoningFoldState();
    const config = { addToPrompts: true, maxAdditions: 10, reasoningPrefix: '<think>', reasoningSuffix: '</think>' };
    const result = foldReasoningIntoMessage(state, 'hello', null, false, null, config);
    assert.equal(result.content, 'hello');
    assert.equal(result.state.counter, 0);
});

test('foldReasoningIntoMessage: sends an empty block as prefix and suffix', () => {
    const state = createReasoningFoldState();
    const config = { addToPrompts: true, maxAdditions: 10, reasoningPrefix: '<|channel>thought\n', reasoningSeparator: '\n\n', reasoningSuffix: '<channel|>' };
    const result = foldReasoningIntoMessage(state, 'hello', '', false, null, config);
    assert.equal(result.content, '<|channel>thought\n<channel|>\n\nhello');
    assert.equal(result.state.counter, 1);
});

test('foldReasoningIntoMessage: opens an empty block on an empty continued message', () => {
    const state = createReasoningFoldState();
    const config = { addToPrompts: true, maxAdditions: 10, reasoningPrefix: '<think>', reasoningSuffix: '</think>' };
    const result = foldReasoningIntoMessage(state, '', '', true, null, config);
    assert.equal(result.content, '<think>');
    assert.equal(result.state.prefixIncomplete, true);
});

test('foldReasoningIntoMessage: omits an empty block with add to prompts off', () => {
    const state = createReasoningFoldState();
    const config = { addToPrompts: false, maxAdditions: 10, reasoningPrefix: '<think>', reasoningSuffix: '</think>' };
    const result = foldReasoningIntoMessage(state, 'hello', '', false, null, config);
    assert.equal(result.content, 'hello');
});

test('foldReasoningIntoMessage: marks prefixIncomplete for isPrefix without content', () => {
    const state = createReasoningFoldState();
    const config = { addToPrompts: true, maxAdditions: 10, reasoningPrefix: '<think>', reasoningSeparator: '\n\n', reasoningSuffix: '</think>' };
    const result = foldReasoningIntoMessage(state, '', 'my reasoning', true, 42, config);
    assert.equal(result.content, '<think>my reasoning');
    assert.equal(result.state.prefixReasoning, 'my reasoning');
    assert.equal(result.state.prefixReasoningFormatted, '<think>my reasoning');
    assert.equal(result.state.prefixLength, '<think>my reasoning'.length);
    assert.equal(result.state.prefixDuration, 42);
    assert.equal(result.state.prefixIncomplete, true);
});

test('foldReasoningIntoMessage: joins prefix, reasoning, suffix, separator and content', () => {
    const state = createReasoningFoldState();
    const config = { addToPrompts: true, maxAdditions: 10, reasoningPrefix: '<think>', reasoningSeparator: '\n\n', reasoningSuffix: '</think>' };
    const result = foldReasoningIntoMessage(state, 'the body', 'my reasoning', false, 7, config);
    assert.equal(result.content, '<think>my reasoning</think>\n\nthe body');
});

test('foldReasoningIntoMessage: marks prefixIncomplete false for a complete isPrefix', () => {
    const state = createReasoningFoldState();
    const config = { addToPrompts: true, maxAdditions: 10, reasoningPrefix: '<think>', reasoningSeparator: '\n\n', reasoningSuffix: '</think>' };
    const result = foldReasoningIntoMessage(state, 'the body', 'my reasoning', true, 7, config);
    assert.equal(result.content, '<think>my reasoning</think>\n\nthe body');
    assert.equal(result.state.prefixReasoningFormatted, '<think>my reasoning</think>\n\n');
    assert.equal(result.state.prefixLength, '<think>my reasoning</think>\n\n'.length);
    assert.equal(result.state.prefixDuration, 7);
    assert.equal(result.state.prefixIncomplete, false);
});

test('foldReasoningIntoMessage: increments the counter once per successful call', () => {
    let state = createReasoningFoldState();
    const config = { addToPrompts: true, maxAdditions: 100 };
    for (let i = 0; i < 5; i++) {
        const result = foldReasoningIntoMessage(state, `body-${i}`, `reasoning-${i}`, false, null, config);
        assert.equal(result.state.counter, i + 1);
        state = result.state;
    }
    assert.equal(state.counter, 5);
});

test('foldReasoningIntoMessage: substitutes params in prefix, separator and suffix', () => {
    const state = createReasoningFoldState();
    const config = {
        addToPrompts: true,
        maxAdditions: 10,
        reasoningPrefix: '[{{user}} thinks: ',
        reasoningSeparator: ' -- said by {{char}} --',
        reasoningSuffix: ']',
        macroContext: { name1: 'Alice', name2: 'Bob' },
    };
    const result = foldReasoningIntoMessage(state, 'hi', 'stuff', false, null, config);
    assert.equal(result.content, '[Alice thinks: stuff] -- said by Bob --hi');
});

test('removeReasoningPrefix: slices when prefixLength > 0', () => {
    const state = { ...createReasoningFoldState(), prefixLength: 5 };
    assert.equal(removeReasoningPrefix(state, '12345rest'), 'rest');
});

test('removeReasoningPrefix: passes through unchanged while prefixLength is -1', () => {
    const state = createReasoningFoldState();
    assert.equal(state.prefixLength, -1);
    assert.equal(removeReasoningPrefix(state, 'unchanged'), 'unchanged');
});
