import { expect, test } from 'vite-plus/test';
import {
    NO_CONNECTION,
    UNLOCKED_CONTEXT,
    contextCapOf,
    limitRecord,
    limitsFor,
    serverContextOf,
    withinAllowed,
} from './model-limits.ts';

test('derives context from the model name without a source list', () => {
    expect(limitsFor('openai', 'gpt-4.1-mini', false).context).toBe(1_000_000);
    expect(limitsFor('openai', 'gpt-4', false).context).toBe(8191);
    expect(limitsFor('openai', 'something-new', false).context).toBe(128_000);
    expect(limitsFor('claude', 'claude-opus-4-7', false).context).toBe(1_000_000);
    expect(limitsFor('claude', 'claude-3-haiku', false).context).toBe(200_000);
    expect(limitsFor('cohere', 'command-r-plus', false).context).toBe(128_000);
    expect(limitsFor('xai', 'grok-4-fast-reasoning', false).context).toBe(2_000_000);
    expect(limitsFor('zai', 'glm-4.5v', false).context).toBe(65535);
    expect(limitsFor('minimax', 'M2-her', true).context).toBe(65536);
});

test("prefers the source's model list over name rules", () => {
    const models = [{ id: 'gemini-x', inputTokenLimit: 50_000, maxTemperature: 1.5 }, { id: 'gemini-2.5-pro' }];
    expect(limitsFor('makersuite', 'gemini-x', false, models)).toMatchObject({ context: 50_000, temperature: 1.5 });
    expect(limitsFor('makersuite', 'gemini-2.5-pro', false, models)).toMatchObject({
        context: 1_000_000,
        temperature: 2,
    });
    expect(limitsFor('makersuite', 'gemma-3-4b', false).temperature).toBe(1);
    const workers = [{ id: 'm', properties: [{ property_id: 'context_window', value: '24000' }] }];
    expect(limitsFor('workers_ai', 'm', false, workers)).toMatchObject({ context: 24_000, temperature: 5 });
    expect(limitsFor('aimlapi', 'a', false, [{ id: 'a', info: { contextLength: 9000 } }]).context).toBe(9000);
});

test('uses the unlocked maximum when unlocked', () => {
    expect(limitsFor('openai', 'gpt-4', true).context).toBe(UNLOCKED_CONTEXT);
    expect(limitsFor('custom', 'anything', false).context).toBe(128_000);
    expect(limitsFor('custom', 'vllm', false, [{ id: 'vllm', max_model_len: 40960 }]).context).toBe(40960);
    expect(limitsFor('custom', 'anything', true).context).toBe(UNLOCKED_CONTEXT);
});

test('limits penalties by source', () => {
    expect(limitsFor('cohere', 'command', false).penalties).toEqual({ min: 0, max: 1 });
    expect(limitsFor('openai', 'gpt-4', false).penalties).toEqual({ min: -2, max: 2 });
});

test("clamps settings to the model's limits", () => {
    const none = () => [];
    const values = {
        'chat/temperature': 1.6,
        'chat/openai_max_context': 300_000,
        'chat/frequency_penalty': -1,
        'chat/presence_penalty': 0.5,
    };
    const claude = { ...NO_CONNECTION, api: 'openai', source: 'claude', model: 'claude-3-haiku' };
    expect(withinAllowed(values, none, claude)).toMatchObject({
        'chat/temperature': 1,
        'chat/openai_max_context': 200_000,
        'chat/frequency_penalty': -1,
        'chat/presence_penalty': 0.5,
    });
    expect(values['chat/temperature']).toBe(1.6);
    const cohere = { ...values, 'chat/temperature': 0.5, 'chat/openai_max_context': 2000 };
    expect(withinAllowed(cohere, none, { ...claude, source: 'cohere' })).toMatchObject({
        'chat/frequency_penalty': 0,
        'chat/presence_penalty': 0.5,
    });
    const within = { 'chat/temperature': 1 };
    expect(withinAllowed(within, none, { ...NO_CONNECTION, api: 'openai', source: 'openai', model: 'gpt-4o' })).toBe(
        within,
    );
    expect(withinAllowed(values, none, NO_CONNECTION), 'no chat completion connection, no model to limit by').toBe(
        values,
    );
});

test('keeps only the model record fields the limits read', () => {
    const record = {
        id: 'm',
        name: 'Model',
        description: 'long',
        context_length: 9000,
        properties: [
            { property_id: 'context_window', value: '9000' },
            { property_id: 'price', value: 1 },
        ],
        info: { contextLength: 9000, developer: 'x' },
    };
    const kept = limitRecord(record);
    expect(kept).toEqual({
        id: 'm',
        context_length: 9000,
        properties: [{ property_id: 'context_window', value: '9000' }],
        info: { contextLength: 9000 },
    });
    for (const source of ['openrouter', 'workers_ai', 'aimlapi'])
        expect(limitsFor(source, 'm', false, [kept])).toEqual(limitsFor(source, 'm', false, [record]));
});

test('reads a context-limited value as the locked limit until unlocked', () => {
    const values = {
        max_context_unlocked: false,
        max_context: 20_000,
        'text/rep_pen_range': 9000,
        'text/top_k': -1,
    };
    const ooba = { ...NO_CONNECTION, api: 'textgenerationwebui', textType: 'ooba' };
    expect(withinAllowed(values, () => [], ooba)).toMatchObject({
        max_context: 8192,
        'text/rep_pen_range': 8192,
        'text/top_k': 0,
    });
    expect(values.max_context).toBe(20_000);
    const unlocked = { ...values, max_context_unlocked: true };
    expect(withinAllowed(unlocked, () => [], ooba)['max_context']).toBe(20_000);
    const vllm = withinAllowed(values, () => [], { ...ooba, textType: 'vllm' });
    expect(vllm['text/top_k'], 'a backend taking -1 for off keeps it').toBe(-1);
});

test('with context_size_derived, max_context is the context size a llama.cpp or KoboldCpp server reported', () => {
    const llamacpp = { ...NO_CONNECTION, api: 'textgenerationwebui', textType: 'llamacpp', model: 'q' };
    const models = (source: string) => (source === 'llamacpp' ? [{ id: 'q', max_context_length: 32768 }] : []);
    const values = { max_context: 4096, context_size_derived: true };
    expect(serverContextOf(values, models, llamacpp)).toBe(32768);
    expect(withinAllowed(values, models, llamacpp)['max_context'], 'past the locked limit').toBe(32768);
    expect(withinAllowed({ ...values, context_size_derived: false }, models, llamacpp)['max_context']).toBe(4096);
    expect(serverContextOf(values, models, { ...llamacpp, model: 'other' }), 'another model').toBeNull();
    expect(serverContextOf(values, models, { ...llamacpp, textType: 'vllm' })).toBeNull();
});

test("NovelAI's limit for the subscription tier bounds max_context", () => {
    const novel = { ...NO_CONNECTION, api: 'novel', model: 'kayra-v1' };
    const models = (source: string) => (source === 'novel' ? [{ id: 'kayra-v1', max_context_length: 4096 }] : []);
    expect(contextCapOf(models, novel)).toBe(4096);
    expect(withinAllowed({ max_context: 8192 }, models, novel)['max_context']).toBe(4096);
    expect(withinAllowed({ max_context: 2048 }, models, novel)['max_context']).toBe(2048);
    expect(
        contextCapOf(() => [], novel),
        'no tier reported',
    ).toBeNull();
    expect(contextCapOf(models, { ...novel, api: 'openai' })).toBeNull();
});
