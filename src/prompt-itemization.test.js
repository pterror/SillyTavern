import assert from 'node:assert/strict';
import { test } from 'node:test';
import { promptSummaryOf } from './prompt-itemization.js';

test('generation summaries contain counts, never prompt content or sampler settings', async () => {
    const summarize = text => promptSummaryOf({
        itemize: async () => ({ total: 42, tokenizer: { name: 'test' }, rawPrompt: text, sampler_config: { messages: text } }),
        promptManagerParts: () => ({
            parts: [{ identifier: 'chatHistory', tokens: 40, messages: [{ content: text }] }],
            overridden: ['main'],
        }),
    });
    const summary = await summarize('small prompt');
    assert.deepEqual(summary, {
        itemization: { total: 42, tokenizer: { name: 'test' } },
        prompt_manager: { parts: [{ identifier: 'chatHistory', tokens: 40 }], overridden: ['main'] },
    });
    assert.deepEqual(await summarize('large prompt'.repeat(10000)), summary);
});
