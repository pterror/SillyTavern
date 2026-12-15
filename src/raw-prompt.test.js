import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'bun:test';

import { rawPrompt } from './raw-prompt.js';

const plain = JSON.parse(fs.readFileSync(new URL('../default/content/presets/instruct/Plain.json', import.meta.url), 'utf8'));
const context = { macroContext: { name1: 'Ann', name2: 'Rex' }, powerUser: { instruct: plain } };

test('builds chat completion messages with the system prompt first and prefill last', () => {
    const prompt = rawPrompt('openai', { prompt: 'Hello {{char}}.', systemPrompt: 'Be brief.', prefill: 'Well,' }, context);
    assert.deepEqual(prompt, [
        { role: 'system', content: 'Be brief.' },
        { role: 'user', content: 'Hello Rex.' },
        { role: 'assistant', content: 'Well,' },
    ]);
});

test('builds name-prefixed text completion lines with the prefill last, leaving out the template', () => {
    const prompt = rawPrompt('textgenerationwebui', { prompt: [{ role: 'user', content: 'Hi.' }, { role: 'assistant', content: 'Hey.' }], prefill: 'So', instruct: false }, context);
    assert.equal(prompt, 'Ann: Hi.\nRex: Hey.\nSo');
});

test('writes the Plain template\'s lines as upstream wrote them with instruct mode off', () => {
    const prompt = rawPrompt('textgenerationwebui', { prompt: [{ role: 'user', content: 'Hi.' }, { role: 'assistant', content: 'Hey.' }], prefill: 'So' }, context);
    assert.equal(prompt, 'Ann: Hi.\nRex: Hey.\nSo');
});

test('wraps the NovelAI instruction in braces', () => {
    assert.equal(rawPrompt('novel', { prompt: 'Describe the room.' }, context), '{ Ann: Describe the room. }\n');
});

test('rejects no messages and no system prompt', () => {
    assert.throws(() => rawPrompt('openai', { prompt: [] }, context), /No messages provided/);
});
