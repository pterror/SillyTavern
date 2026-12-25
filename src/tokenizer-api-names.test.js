import assert from 'node:assert/strict';
import { test } from 'bun:test';

import { TEXTGEN_TYPES } from './constants.js';
import { findUnpublishedTokenizer, lookupApiTokenizer } from './tokenizer-api-names.js';
import { createTokenizerOutcome, describeTokenizer, resolveTokenizer, tokenizers } from './tokenizer-resolve.js';

/** @param {string} source */
const chat = source => ({ api: 'openai', source });

/** @param {Record<string, any>} state */
async function resolve(state) {
    const { kind, source, model } = await resolveTokenizer({ tokenizerSetting: tokenizers.BEST_MATCH, ...state });
    return { kind, source, model };
}

/** @param {Record<string, any>} state */
async function unknownModelMessage(state) {
    return describeTokenizer(state, await resolveTokenizer(state), createTokenizerOutcome()).messages.unknownModel;
}

test('OpenAI names tiktoken has a prefix for', () => {
    for (const [name, known] of [
        ['gpt-5.5', 'gpt-5'], ['gpt-5-mini', 'gpt-5'], ['openai/gpt-5-mini', 'gpt-5'], ['GPT-5', 'gpt-5'],
        ['gpt-4.1-2025-04-14', 'gpt-4.1'], ['gpt-4o-2024-11-20:batch', 'gpt-4o'], ['chatgpt-4o-latest', 'gpt-4o'],
        ['gpt-4-0613', 'gpt-4'], ['gpt-35-turbo-16k', 'gpt-3.5-turbo'], ['o3-2025-04-16', 'o3'],
        ['ft:gpt-4o-mini-2024-07-18:org::id', 'gpt-4o'], ['ft:gpt-4-0613:org::id', 'gpt-4'],
    ]) {
        assert.deepEqual(lookupApiTokenizer(name, chat('openai')), { tiktoken: known }, name);
    }
    for (const name of ['gpt-6', 'gpt-oss-20b', 'O1-OPEN/OpenO1-LLama-8B-v0.1', '', null, undefined]) {
        assert.equal(lookupApiTokenizer(name, chat('openai')), null, String(name));
    }
});

test('Gemini names Google\'s SDK lists, whole names only', () => {
    for (const [name, source] of [
        ['gemini-2.5-pro', 'gemma-3-it'], ['models/gemini-2.5-flash', 'gemma-3-it'], ['google/gemini-2.5-pro', 'gemma-3-it'],
        ['gemini-3.5-flash', 'gemma-4'],
    ]) {
        assert.deepEqual(lookupApiTokenizer(name, chat('makersuite')), { source }, name);
    }
    for (const name of ['gemini-3.5-pro', 'gemini-2.5-pro-tts']) {
        assert.equal(lookupApiTokenizer(name, chat('makersuite')), null, name);
    }
});

test('DeepSeek\'s names count on its own API only', () => {
    for (const [name, source] of [
        ['deepseek-v4-pro', 'deepseek-v4'], ['deepseek-v4-flash', 'deepseek-v4.1'], ['deepseek-flash', 'deepseek-v4.1'],
    ]) {
        assert.deepEqual(lookupApiTokenizer(name, chat('deepseek')), { source }, name);
        assert.equal(lookupApiTokenizer(name, chat('nanogpt')), null, name);
    }
    for (const name of ['deepseek-v5', 'gpt-4o']) {
        assert.equal(lookupApiTokenizer(name, chat('deepseek')), null, name);
    }
});

test('a maker\'s API name resolves to a local tokenizer on hosted services', async () => {
    assert.deepEqual(await resolve({ ...chat('openai'), model: 'gpt-5.5' }), { kind: 'local', source: undefined, model: 'gpt-5' });
    assert.deepEqual(await resolve({ ...chat('nanogpt'), model: 'openai/gpt-5-mini' }), { kind: 'local', source: undefined, model: 'gpt-5' });
    assert.deepEqual(await resolve({ ...chat('makersuite'), model: 'gemini-2.5-pro' }), { kind: 'local', source: 'gemma-3-it', model: undefined });
});

test('open weights named like an API model are not counted as that model', async () => {
    const vllm = { api: 'textgenerationwebui', type: TEXTGEN_TYPES.VLLM, url: '' };
    const estimate = { kind: 'estimate', source: undefined, model: undefined };
    assert.deepEqual(await resolve({ ...vllm, model: 'gpt-4-x-vicuna-13b' }), estimate);
    assert.deepEqual(await resolve({ ...vllm, model: 'O1-OPEN/OpenO1-LLama-8B-v0.1' }), estimate);
    assert.deepEqual(await resolve({ ...chat('custom'), url: '', model: 'O1-OPEN/OpenO1-LLama-8B-v0.1' }), estimate);
});

test('makers that publish no tokenizer', () => {
    for (const [name, maker] of [
        ['claude-opus-4', 'Anthropic'], ['anthropic/claude-3-haiku', 'Anthropic'], ['gpt-6', 'OpenAI'], ['openai/gpt-6', 'OpenAI'],
        ['gemini-3.5-pro', 'Google'], ['x-ai/grok-4', 'xAI'], ['qwen-max', 'Alibaba'], ['qwen3.5-plus', 'Alibaba'],
        ['qwen3.8-flash', 'Alibaba'],
    ]) {
        assert.equal(findUnpublishedTokenizer(name)?.maker, maker, name);
    }
    for (const name of [
        'claude-2.1', 'claude-v2', 'claude-instant-1.2', 'gpt-oss-20b', 'openai/gpt-oss-120b', 'grok-2', 'qwen3.8-flash-next', 'Qwen3-8B',
        'some-model', '', null, undefined,
    ]) {
        assert.equal(findUnpublishedTokenizer(name), null, String(name));
    }
});

test('the estimate for such a model names the maker; for any other, it says how to pick a tokenizer', async () => {
    const claude = await unknownModelMessage({ ...chat('claude'), model: 'claude-opus-4' });
    assert.match(claude, /^Anthropic publishes no exact tokenizer for Claude 3 and later;/);
    const other = await unknownModelMessage({ ...chat('groq'), model: 'some-model' });
    assert.match(other, /^No tokenizer known for this model;.*Pick one/);
});
