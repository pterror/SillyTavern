import assert from 'node:assert/strict';
import { test } from 'bun:test';
import { promptSummaryOf } from './prompt-itemization.js';

test('counts parts without prompt content or sampler settings', async () => {
    const summarize = text => promptSummaryOf({
        itemize: async () => ({ total: 42, tokenizer: { name: 'test' }, rawPrompt: text, sampler_config: { messages: text } }),
        promptManagerParts: () => ({
            parts: [{ identifier: 'chat_history', tokens: 40, messages: [{ content: text }] }],
            overridden: ['system_prompt'],
        }),
    });
    const summary = await summarize('small prompt');
    assert.deepEqual(summary, {
        itemization: { total: 42, tokenizer: { name: 'test' } },
        prompt_manager: { parts: [{ identifier: 'chat_history', tokens: 40 }], overridden: ['system_prompt'] },
    });
    assert.deepEqual(await summarize('large prompt'.repeat(10000)), summary);
});
