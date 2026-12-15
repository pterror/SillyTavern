import { expect, test } from 'vite-plus/test';
import { FIELDS, LIMITS, errorOf, fieldAt, fieldOfId, fieldOfSetting, rangeOf } from './protocol.ts';
import { SETTINGS } from './settings-index.js';

test('places every field as one control', () => {
    const ids = [...FIELDS.map((f) => f.id), ...FIELDS.flatMap((f) => f.inputs ?? [])];
    expect(new Set(ids).size).toBe(ids.length);
    const paths = FIELDS.map((f) => f.path);
    expect(new Set(paths).size).toBe(paths.length);
});

test('gives each control kind its inputs', () => {
    for (const field of FIELDS) {
        if (field.kind === 'range' || field.kind === 'number') {
            if (field.min !== undefined && field.max !== undefined) expect(field.min, field.id).toBeLessThan(field.max);
            if (field.step !== undefined) expect(field.step, field.id).toBeGreaterThan(0);
        }
        if (field.kind === 'choice') expect(field.inputs?.length, field.id).toBe(field.options?.length);
        if (field.kind === 'select') expect(field.options?.length, field.id).toBeGreaterThan(0);
        expect(field.label.length, field.id).toBeGreaterThan(0);
    }
});

test('follows the unlock for context-limited fields', () => {
    const context = FIELDS.find((f) => f.id === 'max_context');
    const repetition = FIELDS.find((f) => f.id === 'rep_pen_range_textgenerationwebui');
    const response = FIELDS.find((f) => f.id === 'amount_gen');
    if (!context || !repetition || !response) throw new Error('missing fields');
    expect(rangeOf(context, false)).toEqual(LIMITS.context.locked);
    expect(rangeOf(context, true)).toEqual(LIMITS.context.unlocked);
    expect(rangeOf(repetition, true)).toEqual({
        min: repetition.min,
        max: LIMITS.context.unlocked.max,
        step: repetition.step,
    });
    expect(rangeOf(response, true)).toEqual(LIMITS.response.unlocked);
});

test('exposes World Info activation settings as fields', () => {
    const worldInfo = FIELDS.filter((f) => f.family === 'worldInfo');
    expect(worldInfo.map((f) => f.path).toSorted((one, other) => one.localeCompare(other))).toEqual(
        [
            'world_info_depth',
            'world_info_min_activations',
            'world_info_min_activations_depth_max',
            'world_info_budget',
            'world_info_include_names',
            'world_info_recursive',
            'world_info_overflow_alert',
            'world_info_case_sensitive',
            'world_info_match_whole_words',
            'world_info_character_strategy',
            'world_info_budget_cap',
            'world_info_use_group_scoring',
            'world_info_max_recursion_steps',
        ]
            .map((key) => `world_info_settings.${key}`)
            .toSorted((one, other) => one.localeCompare(other)),
    );
    for (const field of FIELDS.filter((f) => f.excludes !== undefined)) {
        const other = FIELDS.find((f) => f.path === field.excludes);
        expect(other?.kind, field.id).toBe('number');
        expect(other?.min, field.id).toBe(0);
    }
    for (const field of worldInfo) expect(field.tip?.length, field.id).toBeGreaterThan(0);
});

test('draws a setting without presentation from its type, and checks a value by it', () => {
    const gui = fieldOfSetting('kobold/gui_settings');
    expect(gui).toMatchObject({
        kind: 'checkbox',
        label: 'kobold/gui_settings',
        path: 'kai_settings.gui_settings',
        generic: true,
    });
    expect(fieldAt('kai_settings.gui_settings')).toBe(gui);
    expect(errorOf(gui!, 1, { min: undefined, max: undefined, step: undefined })).not.toBeNull();
    expect(errorOf(gui!, false, { min: undefined, max: undefined, step: undefined })).toBeNull();
    expect(fieldOfId(gui!.id)).toBe(gui);
    expect(fieldOfSetting('chat/temperature')?.generic).toBeUndefined();
    const list = Object.entries(SETTINGS).find(
        ([, data]) =>
            Array.isArray(data.default) && data.page !== undefined && data.kind === undefined && data.view !== true,
    )?.[0];
    const listField = fieldOfSetting(list!)!;
    expect(listField.kind).toBe('json');
    expect(errorOf(listField, [], { min: undefined, max: undefined, step: undefined })).toBeNull();
    expect(errorOf(listField, {}, { min: undefined, max: undefined, step: undefined })).not.toBeNull();
});
