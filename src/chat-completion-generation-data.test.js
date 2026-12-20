import assert from 'node:assert/strict';

import { ZAI_ENDPOINT, POLLINATIONS_ENDPOINT, MINIMAX_ENDPOINT } from './constants.js';


const { createGenerationParameters: create } = await import('./chat-completion-generation-data.js');
const { connectionOfUpstream } = await import('./connection.js');

/** Uses the connection selected by upstream's chat completion settings. */
const createGenerationParameters = (settings, model, type, messages, context = {}) =>
    create(settings, model, type, messages, { ...context, connection: connectionOfUpstream({ main_api: 'openai', oai_settings: settings }) });

function baseSettings(overrides = {}) {
    return {
        chat_completion_source: 'openai',
        temp_openai: 1.0,
        freq_pen_openai: 0,
        pres_pen_openai: 0,
        top_p_openai: 1.0,
        top_k_openai: 0,
        min_p_openai: 0,
        top_a_openai: 0,
        repetition_penalty_openai: 1,
        openai_max_tokens: 300,
        stream_openai: false,
        n: 1,
        show_thoughts: false,
        reasoning_effort: 'auto',
        enable_web_search: false,
        request_images: false,
        request_image_resolution: 'standard',
        request_image_aspect_ratio: 'square',
        custom_prompt_post_processing: '',
        verbosity: 'auto',
        seed: -1,
        ...overrides,
    };
}

const messages = [{ role: 'user', content: 'hi' }];

{
    const { generate_data, stream, canMultiSwipe } = await createGenerationParameters(baseSettings(), 'gpt-4o', 'normal', messages);
    assert.equal(generate_data.model, 'gpt-4o');
    assert.equal(generate_data.chat_completion_source, 'openai');
    assert.deepEqual(generate_data.messages, messages);
    assert.equal(stream, false);
    assert.equal(canMultiSwipe, false);
    assert.equal(generate_data.api_type, undefined);
    assert.equal(generate_data.api_server, undefined);
}

{
    const { canMultiSwipe, generate_data } = await createGenerationParameters(baseSettings({ n: 3 }), 'gpt-4o', 'normal', messages);
    assert.equal(canMultiSwipe, true);
    assert.equal(generate_data.n, 3);
}
{
    const { canMultiSwipe, generate_data } = await createGenerationParameters(baseSettings({ n: 3 }), 'gpt-4o', 'quiet', messages);
    assert.equal(canMultiSwipe, false);
    assert.equal(generate_data.n, undefined);
}

{
    const { generate_data } = await createGenerationParameters(baseSettings(), 'o1', 'normal', [{ role: 'system', content: 'sys' }, { role: 'user', content: 'hi' }]);
    assert.equal(generate_data.max_tokens, undefined);
    assert.equal(generate_data.max_completion_tokens, 300);
    assert.equal(generate_data.temperature, undefined);
    assert.equal(generate_data.messages[0].role, 'user');
}

{
    const { generate_data } = await createGenerationParameters(baseSettings({ reasoning_effort: 'auto' }), 'gpt-5.1', 'normal', messages, {
        getStoppingStrings: () => ['STOP'],
    });
    assert.equal(generate_data.max_completion_tokens, 300);
    assert.equal(generate_data.frequency_penalty, undefined);
    assert.equal(generate_data.stop, undefined);
}

{
    let capturedLimit = 'not called';
    const { generate_data } = await createGenerationParameters(
        baseSettings({ chat_completion_source: 'claude', top_k_openai: 5, use_sysprompt: true, assistant_impersonation: 'As {{user}},' }),
        'claude-sonnet-4', 'impersonate', messages,
        { getStoppingStrings: (limit) => { capturedLimit = limit; return []; }, macroContext: { name1: 'Alice', name2: 'Bob' } },
    );
    assert.equal(generate_data.top_k, 5);
    assert.equal(generate_data.use_sysprompt, true);
    assert.equal(generate_data.assistant_prefill, 'As Alice,', 'impersonate: own assistant_prefill');
    assert.equal(capturedLimit, undefined, 'Claude calls getStoppingStrings() with no limit');
}

{
    const { generate_data } = await createGenerationParameters(
        baseSettings({ chat_completion_source: 'claude', assistant_impersonation: 'As {{user}},' }),
        'claude-sonnet-4', 'normal', messages,
    );
    assert.equal(generate_data.assistant_prefill, undefined, 'normal: no assistant_prefill (Start Reply With is the last assistant message)');
}

{
    const { generate_data } = await createGenerationParameters(
        baseSettings({ chat_completion_source: 'claude', reasoning_effort: 'high' }),
        'claude-sonnet-5', 'normal', messages,
    );
    assert.equal(generate_data.temperature, undefined);
    assert.equal(generate_data.top_p, undefined);
    assert.equal(generate_data.reasoning_effort, 'high');
}
{
    const { generate_data } = await createGenerationParameters(
        baseSettings({ chat_completion_source: 'custom', reasoning_effort: 'high' }),
        'claude-sonnet-5', 'normal', messages,
    );
    assert.equal(generate_data.reasoning_effort, undefined);
}

{
    const { generate_data } = await createGenerationParameters(
        baseSettings({
            chat_completion_source: 'openrouter', top_k_openai: 3, min_p_openai: 0.1,
            openrouter_providers: ['a'], openrouter_quantizations: ['fp8'], openrouter_allow_fallbacks: true, openrouter_middleout: 'auto',
        }),
        'anthropic/claude-3', 'normal', messages,
    );
    assert.equal(generate_data.top_k, 3);
    assert.equal(generate_data.min_p, 0.1);
    assert.deepEqual(generate_data.provider, ['a']);
    assert.deepEqual(generate_data.quantizations, ['fp8']);
    assert.equal(generate_data.allow_fallbacks, true);
    assert.equal(generate_data.middleout, 'auto');
}

{
    const { generate_data } = await createGenerationParameters(baseSettings({ chat_completion_source: 'openrouter' }), 'openai/o1', 'normal', messages);
    assert.equal(generate_data.max_completion_tokens, 300);
    assert.equal(generate_data.max_tokens, undefined);
}

{
    const { generate_data } = await createGenerationParameters(
        baseSettings({ chat_completion_source: 'cohere', top_p_openai: 5, freq_pen_openai: -3, pres_pen_openai: 3 }),
        'command-r', 'normal', messages,
    );
    assert.equal(generate_data.top_p, 0.99);
    assert.equal(generate_data.frequency_penalty, 0);
    assert.equal(generate_data.presence_penalty, 1);
}

{
    const { generate_data } = await createGenerationParameters(baseSettings({ chat_completion_source: 'minimax', temp_openai: 0 }), 'abab', 'normal', messages);
    assert.ok(generate_data.temperature > 0);
    assert.equal(generate_data.minimax_endpoint, MINIMAX_ENDPOINT.GLOBAL);
}

{
    const { generate_data } = await createGenerationParameters(baseSettings({ chat_completion_source: 'zai' }), 'glm-4', 'normal', messages);
    assert.equal(generate_data.zai_endpoint, ZAI_ENDPOINT.COMMON);
    assert.equal(generate_data.presence_penalty, undefined);
}

{
    const { generate_data } = await createGenerationParameters(baseSettings({ chat_completion_source: 'pollinations' }), 'openai', 'normal', messages);
    assert.equal(generate_data.pollinations_endpoint, POLLINATIONS_ENDPOINT.AUTHENTICATED);
}

{
    const { generate_data } = await createGenerationParameters(baseSettings({ chat_completion_source: 'groq', n: 2 }), 'llama3', 'normal', messages, { useLogprobs: true });
    assert.equal(generate_data.logprobs, undefined);
    assert.equal(generate_data.n, undefined);
}

{
    const { generate_data } = await createGenerationParameters(baseSettings(), 'gpt-4o', 'normal', messages, { getStoppingStrings: () => [] });
    assert.equal(generate_data.stop, undefined);
}

{
    const withTools = await createGenerationParameters(baseSettings(), 'gpt-4o', 'normal', messages, { toolsPayload: { tools: ['x'] } });
    assert.deepEqual(withTools.generate_data.tools, ['x']);

    const multiswipeIgnoresTools = await createGenerationParameters(baseSettings({ n: 3 }), 'gpt-4o', 'normal', messages, { toolsPayload: { tools: ['x'] } });
    assert.equal(multiswipeIgnoresTools.generate_data.tools, undefined);
}

{
    const empty = await createGenerationParameters(baseSettings(), 'gpt-4o', 'normal', messages, { logitBias: {} });
    assert.equal(empty.generate_data.logit_bias, undefined);

    const nonEmpty = await createGenerationParameters(baseSettings(), 'gpt-4o', 'normal', messages, { logitBias: { 123: -100 } });
    assert.deepEqual(nonEmpty.generate_data.logit_bias, { 123: -100 });
}

{
    const { generate_data } = await createGenerationParameters(baseSettings(), 'gpt-3.5-turbo', 'normal', messages, {
        biasPresetEntries: [{ text: 'hello', value: -100 }],
    });
    assert.equal(typeof generate_data.logit_bias, 'object');
    assert.deepEqual(Object.values(generate_data.logit_bias), [-100]);

    const { generate_data: overridden } = await createGenerationParameters(baseSettings(), 'gpt-3.5-turbo', 'normal', messages, {
        logitBias: { 1: 1 },
        biasPresetEntries: [{ text: 'hello', value: -100 }],
    });
    assert.deepEqual(overridden.logit_bias, { 1: 1 });

    const { generate_data: none } = await createGenerationParameters(baseSettings(), 'gpt-3.5-turbo', 'normal', messages, {});
    assert.equal(none.logit_bias, undefined);

    const { generate_data: claudeGen } = await createGenerationParameters(baseSettings({ chat_completion_source: 'claude' }), 'claude-3-opus', 'normal', messages, {
        biasPresetEntries: [{ text: 'hello', value: -100 }],
    });
    assert.equal(claudeGen.logit_bias, undefined);
}

await assert.rejects(() => createGenerationParameters(baseSettings(), 'gpt-4o', 'normal', 'not an array'), /messages must be an array/);

console.log('chat-completion-generation-data.test.js: all assertions passed');

// New model IDs must get the same request restrictions as the existing families.
for (const model of ['gpt-6.1-sol', 'gpt-6.1-terra']) {
    const { generate_data } = await createGenerationParameters(baseSettings({ reasoning_effort: 'max' }), model, 'normal', messages);
    assert.equal(generate_data.max_completion_tokens, 300);
    assert.equal(generate_data.max_tokens, undefined);
    assert.equal(generate_data.reasoning_effort, 'max');
    assert.equal(generate_data.temperature, undefined);
}
{
    const { generate_data } = await createGenerationParameters(baseSettings({ reasoning_effort: 'min' }), 'gpt-6.1-terra', 'normal', messages);
    assert.equal(generate_data.reasoning_effort, 'none');
    assert.equal(generate_data.temperature, 1);
}
{
    const { generate_data } = await createGenerationParameters(baseSettings({ chat_completion_source: 'claude' }), 'claude-haiku-5-5', 'normal', messages);
    assert.equal(generate_data.temperature, undefined);
    assert.equal(generate_data.top_p, undefined);
}
{
    const input = [{ role: 'system', content: [{ type: 'text', text: 'Instructions' }, { type: 'image_url', image_url: { url: 'data:image/png;base64,aA==' } }] }];
    const { generate_data } = await createGenerationParameters(baseSettings({ chat_completion_source: 'deepseek' }), 'deepseek-flash', 'normal', input);
    assert.deepEqual(generate_data.messages, [{ role: 'system', content: [{ type: 'text', text: 'Instructions' }] }]);
}

// `reasoning_effort` off/min/auto: the value each source's sender reads.
{
    const effortOf = async (source, model, reasoning_effort, extra = {}) =>
        (await createGenerationParameters(baseSettings({ chat_completion_source: source, reasoning_effort, ...extra }), model, 'normal', messages)).generate_data.reasoning_effort;
    // The sender turns `off` into `chat_template_kwargs` (non-OpenAI model names) or the provider's thinking switch.
    assert.equal(await effortOf('custom', 'gemma-4', 'off'), 'off');
    assert.equal(await effortOf('custom', 'gemma-4', 'min'), 'low');
    assert.equal(await effortOf('custom', 'gemma-4', 'auto'), undefined);
    assert.equal(await effortOf('custom', 'gpt-5.1', 'off'), 'none', 'custom, OpenAI model: OpenAI mapping');
    assert.equal(await effortOf('custom', 'o3', 'off'), 'low', 'custom, OpenAI model without none: as min');
    assert.equal(await effortOf('openai', 'gpt-5.1', 'off'), 'none');
    assert.equal(await effortOf('openai', 'gpt-5.1', 'min'), 'min');
    assert.equal(await effortOf('openai', 'gpt-5', 'off'), 'min', 'gpt-5 has no none: minimal, as min');
    assert.equal(await effortOf('openai', 'o3', 'off'), 'low', 'o3: lowest');
    assert.equal(await effortOf('openai', 'gpt-5.1', 'auto'), undefined);
    assert.equal(await effortOf('azure_openai', 'gpt-5.4', 'off'), 'none');
    assert.equal(await effortOf('openrouter', 'qwen/qwen3', 'off', { show_thoughts: true }), 'none');
    assert.equal(await effortOf('deepseek', 'deepseek-flash', 'off'), 'off');
    assert.equal(await effortOf('deepseek', 'deepseek-flash', 'min'), 'low');
    assert.equal(await effortOf('xai', 'grok-3-mini', 'off'), 'low', 'no off: as min');
    assert.equal(await effortOf('fireworks', 'some-model', 'off'), 'low', 'no off: as min');
    // Claude and Google map in their senders.
    assert.equal(await effortOf('claude', 'claude-sonnet-4', 'off'), 'off');
    assert.equal(await effortOf('makersuite', 'gemini-2.5-flash', 'off'), 'off');
}
