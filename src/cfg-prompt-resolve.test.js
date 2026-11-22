import assert from 'node:assert/strict';
import { test } from 'node:test';

import { cfgType, getGuidanceScale, getCfgPrompt, adjustMaxContextForCfg } from './cfg-prompt-resolve.js';

const fakeCountTokens = async (text) => text.length;

test('getGuidanceScale returns the chat level when active', () => {
    const result = getGuidanceScale({ chatGuidanceScale: 3 });
    assert.deepStrictEqual(result, { type: cfgType.chat, value: 3 });
});

test('getGuidanceScale skips the chat level with groupchatIndividualChars', () => {
    const result = getGuidanceScale({ chatGuidanceScale: 3, groupchatIndividualChars: true, charaCfg: { guidance_scale: 4 } });
    assert.deepStrictEqual(result, { type: cfgType.chara, value: 4 });
});

test('getGuidanceScale returns the character level outside a group', () => {
    const result = getGuidanceScale({ isGroup: false, charaCfg: { guidance_scale: 2.5 } });
    assert.deepStrictEqual(result, { type: cfgType.chara, value: 2.5 });
});

test('getGuidanceScale returns the character level with groupchatCharOverride', () => {
    const result = getGuidanceScale({ isGroup: true, groupchatIndividualChars: true, charaCfg: { guidance_scale: 2.5 } });
    assert.deepStrictEqual(result, { type: cfgType.chara, value: 2.5 });
});

test('getGuidanceScale ignores charaCfg in a group without override', () => {
    const result = getGuidanceScale({ isGroup: true, charaCfg: { guidance_scale: 2.5 }, globalCfg: { guidance_scale: 7 } });
    assert.deepStrictEqual(result, { type: cfgType.global, value: 7 });
});

test('getGuidanceScale returns the global level when active', () => {
    const result = getGuidanceScale({ globalCfg: { guidance_scale: 5 } });
    assert.deepStrictEqual(result, { type: cfgType.global, value: 5 });
});

test('getGuidanceScale disables the chat level at guidance_scale 1', () => {
    const result = getGuidanceScale({ chatGuidanceScale: 1, globalCfg: { guidance_scale: 5 } });
    assert.deepStrictEqual(result, { type: cfgType.global, value: 5 });
});

test('getGuidanceScale disables the character level at guidance_scale 1', () => {
    const result = getGuidanceScale({ charaCfg: { guidance_scale: 1 }, globalCfg: { guidance_scale: 5 } });
    assert.deepStrictEqual(result, { type: cfgType.global, value: 5 });
});

test('getGuidanceScale disables the global level at guidance_scale 1', () => {
    const result = getGuidanceScale({ globalCfg: { guidance_scale: 1 } });
    assert.strictEqual(result, undefined);
});

test('getGuidanceScale returns undefined when nothing is active', () => {
    const result = getGuidanceScale({});
    assert.strictEqual(result, undefined);
});

test('getCfgPrompt resolves the chat prompt alone', () => {
    const guidanceScale = { type: cfgType.chat, value: 3 };
    const result = getCfgPrompt(guidanceScale, true, {
        chatMetadataPrompts: { negativePrompt: 'chat-negative' },
    });
    assert.deepStrictEqual(result, { value: 'chat-negative', depth: 1 });
});

test('getCfgPrompt resolves the character prompt alone', () => {
    const guidanceScale = { type: cfgType.chara, value: 3 };
    const result = getCfgPrompt(guidanceScale, false, {
        charaCfg: { positive_prompt: 'chara-positive' },
    });
    assert.deepStrictEqual(result, { value: 'chara-positive', depth: 1 });
});

test('getCfgPrompt resolves the global prompt alone', () => {
    const guidanceScale = { type: cfgType.global, value: 3 };
    const result = getCfgPrompt(guidanceScale, true, {
        globalCfg: { negative_prompt: 'global-negative' },
    });
    assert.deepStrictEqual(result, { value: 'global-negative', depth: 1 });
});

test('getCfgPrompt adds the promptCombine sources', () => {
    const guidanceScale = { type: cfgType.chat, value: 3 };
    const result = getCfgPrompt(guidanceScale, false, {
        chatMetadataPrompts: { positivePrompt: 'CHAT' },
        charaCfg: { positive_prompt: 'CHARA' },
        globalCfg: { positive_prompt: 'GLOBAL' },
        promptCombine: [cfgType.chara, cfgType.global],
    });
    assert.strictEqual(result.value.includes('CHAT'), true);
    assert.strictEqual(result.value.includes('CHARA'), true);
    assert.strictEqual(result.value.includes('GLOBAL'), true);
});

test('getCfgPrompt orders combined sources global, chara, chat', () => {
    const guidanceScale = { type: cfgType.chat, value: 3 };
    const result = getCfgPrompt(guidanceScale, false, {
        chatMetadataPrompts: { positivePrompt: 'AAA' },
        charaCfg: { positive_prompt: 'BBB' },
        globalCfg: { positive_prompt: 'CCC' },
        promptCombine: [cfgType.chara, cfgType.global],
        promptSeparator: JSON.stringify('|'),
    });
    assert.strictEqual(result.value, 'CCC|BBB|AAA');
});

test('getCfgPrompt joins with a custom JSON separator', () => {
    const guidanceScale = { type: cfgType.chat, value: 3 };
    const result = getCfgPrompt(guidanceScale, false, {
        chatMetadataPrompts: { positivePrompt: 'A' },
        charaCfg: { positive_prompt: 'B' },
        promptCombine: [cfgType.chara],
        promptSeparator: JSON.stringify(' -- '),
    });
    assert.strictEqual(result.value, 'B -- A');
});

test('getCfgPrompt falls back to \\n for an invalid JSON separator', () => {
    const guidanceScale = { type: cfgType.chat, value: 3 };
    const result = getCfgPrompt(guidanceScale, false, {
        chatMetadataPrompts: { positivePrompt: 'A' },
        charaCfg: { positive_prompt: 'B' },
        promptCombine: [cfgType.chara],
        promptSeparator: 'not valid json {{{',
    });
    assert.strictEqual(result.value, 'B\nA');
});

test('getCfgPrompt joins with \\n by default', () => {
    const guidanceScale = { type: cfgType.chat, value: 3 };
    const result = getCfgPrompt(guidanceScale, false, {
        chatMetadataPrompts: { positivePrompt: 'A' },
        charaCfg: { positive_prompt: 'B' },
        promptCombine: [cfgType.chara],
    });
    assert.strictEqual(result.value, 'B\nA');
});

test('getCfgPrompt drops empty sources before joining', () => {
    const guidanceScale = { type: cfgType.chat, value: 3 };
    const result = getCfgPrompt(guidanceScale, false, {
        chatMetadataPrompts: { positivePrompt: 'A' },
        charaCfg: { positive_prompt: '' },
        globalCfg: { positive_prompt: undefined },
        promptCombine: [cfgType.chara, cfgType.global],
    });
    assert.strictEqual(result.value, 'A');
});

test('getCfgPrompt defaults insertionDepth to 1', () => {
    const guidanceScale = { type: cfgType.chat, value: 3 };
    const result = getCfgPrompt(guidanceScale, false, {
        chatMetadataPrompts: { positivePrompt: 'A' },
    });
    assert.strictEqual(result.depth, 1);
});

test('getCfgPrompt passes a given insertionDepth through', () => {
    const guidanceScale = { type: cfgType.chat, value: 3 };
    const result = getCfgPrompt(guidanceScale, false, {
        chatMetadataPrompts: { positivePrompt: 'A' },
        promptInsertionDepth: 4,
    });
    assert.strictEqual(result.depth, 4);
});

test('adjustMaxContextForCfg subtracts the larger prompt\'s token count', async () => {
    const cfgGuidanceScale = { type: cfgType.chat, value: 3 };
    const result = await adjustMaxContextForCfg({
        cfgGuidanceScale,
        thisMaxContext: 1000,
        countTokens: fakeCountTokens,
        chatMetadataPrompts: { negativePrompt: 'short', positivePrompt: 'a much longer positive prompt string' },
    });
    const negativeLen = 'short'.length;
    const positiveLen = 'a much longer positive prompt string'.length;
    assert.ok(positiveLen > negativeLen);
    assert.strictEqual(result.thisMaxContext, 1000 - positiveLen);
    assert.strictEqual(result.negativePrompt.value, 'short');
    assert.strictEqual(result.positivePrompt.value, 'a much longer positive prompt string');
});

test('adjustMaxContextForCfg keeps the context when both prompts are empty', async () => {
    const cfgGuidanceScale = { type: cfgType.chat, value: 3 };
    const result = await adjustMaxContextForCfg({
        cfgGuidanceScale,
        thisMaxContext: 1000,
        countTokens: fakeCountTokens,
        chatMetadataPrompts: { negativePrompt: '', positivePrompt: '' },
    });
    assert.strictEqual(result.thisMaxContext, 1000);
});

test('adjustMaxContextForCfg keeps the context without cfgGuidanceScale', async () => {
    const result = await adjustMaxContextForCfg({
        cfgGuidanceScale: undefined,
        thisMaxContext: 1000,
        countTokens: fakeCountTokens,
        chatMetadataPrompts: { negativePrompt: 'nonempty', positivePrompt: 'nonempty' },
    });
    assert.strictEqual(result.thisMaxContext, 1000);
    assert.strictEqual(result.negativePrompt, undefined);
    assert.strictEqual(result.positivePrompt, undefined);
});

test('adjustMaxContextForCfg keeps the context when cfgGuidanceScale.value is 1', async () => {
    const result = await adjustMaxContextForCfg({
        cfgGuidanceScale: { type: cfgType.chat, value: 1 },
        thisMaxContext: 1000,
        countTokens: fakeCountTokens,
        chatMetadataPrompts: { negativePrompt: 'nonempty', positivePrompt: 'nonempty' },
    });
    assert.strictEqual(result.thisMaxContext, 1000);
    assert.strictEqual(result.negativePrompt, undefined);
    assert.strictEqual(result.positivePrompt, undefined);
});
