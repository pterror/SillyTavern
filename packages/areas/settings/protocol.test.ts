import { expect, test } from 'vite-plus/test';
import { FIELDS, LIMITS, errorOf, fieldAt, fieldOfId, fieldOfSetting, rangeOf } from './protocol.ts';
import { SETTINGS } from './settings-index.js';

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
