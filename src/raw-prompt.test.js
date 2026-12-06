import assert from 'node:assert/strict';
import { test } from 'bun:test';

import { rawPrompt } from './raw-prompt.js';

const context = { macroContext: { name1: 'Ann', name2: 'Rex' }, powerUser: { instruct: { enabled: false } } };

test('builds chat completion messages with the system prompt first and prefill last', () => {
    const prompt = rawPrompt('openai', { prompt: 'Hello {{char}}.', systemPrompt: 'Be brief.', prefill: 'Well,' }, context);
    assert.deepEqual(prompt, [
        { role: 'system', content: 'Be brief.' },
        { role: 'user', content: 'Hello Rex.' },
        { role: 'assistant', content: 'Well,' },
    ]);
});

test('builds name-prefixed text completion lines with the prefill last', () => {
    const prompt = rawPrompt('textgenerationwebui', { prompt: [{ role: 'user', content: 'Hi.' }, { role: 'assistant', content: 'Hey.' }], prefill: 'So' }, context);
    assert.equal(prompt, 'Ann: Hi.\nRex: Hey.\nSo');
});

test('wraps the NovelAI instruction in braces', () => {
    assert.equal(rawPrompt('novel', { prompt: 'Describe the room.' }, context), '{ Ann: Describe the room. }\n');
});

test('rejects no messages and no system prompt', () => {
    assert.throws(() => rawPrompt('openai', { prompt: [] }, context), /No messages provided/);
});
