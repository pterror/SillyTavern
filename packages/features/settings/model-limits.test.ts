import { expect, test } from 'vite-plus/test';
import {
    NO_CONNECTION,
    UNLOCKED_CONTEXT,
    limitRecord,
    limitsFor,
    withinAllowed,
    withinLimits,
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
    expect(limitsFor('custom', 'anything', false).context).toBe(UNLOCKED_CONTEXT);
});

test('limits penalties by source', () => {
    expect(limitsFor('cohere', 'command', false).penalties).toEqual({ min: 0, max: 1 });
    expect(limitsFor('openai', 'gpt-4', false).penalties).toEqual({ min: -2, max: 2 });
});

test("clamps settings to the model's limits", () => {
    const none = () => [];
    const settings = {
        main_api: 'openai',
        oai_settings: {
            chat_completion_source: 'claude',
            claude_model: 'claude-3-haiku',
            temp_openai: 1.6,
            openai_max_context: 300_000,
            freq_pen_openai: -1,
            pres_pen_openai: 0.5,
        },
    };
    const claude = { ...NO_CONNECTION, api: 'openai', source: 'claude', model: 'claude-3-haiku' };
    expect(withinLimits(settings, none, claude).oai_settings).toMatchObject({
        temp_openai: 1,
        openai_max_context: 200_000,
        freq_pen_openai: -1,
        pres_pen_openai: 0.5,
    });
    expect(settings.oai_settings.temp_openai).toBe(1.6);
    const cohere = {
        oai_settings: {
            ...settings.oai_settings,
            chat_completion_source: 'cohere',
            temp_openai: 0.5,
            openai_max_context: 2000,
        },
    };
    expect(withinLimits(cohere, none, { ...claude, source: 'cohere' }).oai_settings).toMatchObject({
        freq_pen_openai: 0,
        pres_pen_openai: 0.5,
    });
    const within = { oai_settings: { chat_completion_source: 'openai', openai_model: 'gpt-4o', temp_openai: 1 } };
    expect(withinLimits(within, none, { ...NO_CONNECTION, api: 'openai', source: 'openai', model: 'gpt-4o' })).toBe(
        within,
    );
    expect(withinLimits(settings, none, NO_CONNECTION), 'no chat completion connection, no model to limit by').toBe(
        settings,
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
    const settings = {
        power_user: { max_context_unlocked: false },
        max_context: 20_000,
        textgenerationwebui_settings: { rep_pen_range: 9000, type: 'ooba', top_k: -1 },
    };
    const ooba = { ...NO_CONNECTION, api: 'textgenerationwebui', textType: 'ooba' };
    const limitedSettings = withinAllowed(settings, () => [], ooba);
    expect(limitedSettings.max_context).toBe(8192);
    expect(limitedSettings.textgenerationwebui_settings).toMatchObject({ rep_pen_range: 8192, top_k: 0 });
    expect(settings.max_context).toBe(20_000);
    const unlocked = { ...settings, power_user: { max_context_unlocked: true } };
    expect(withinAllowed(unlocked, () => [], ooba).max_context).toBe(20_000);
    const vllm = withinAllowed(settings, () => [], { ...ooba, textType: 'vllm' });
    expect(vllm.textgenerationwebui_settings.top_k, 'a backend taking -1 for off keeps it').toBe(-1);
});
