import { expect, test } from 'vite-plus/test';
import {
    FIELDS,
    LIMITS,
    PAGE_TAGS,
    PLACES,
    errorOf,
    fieldOfId,
    fieldOfSetting,
    pageFieldOf,
    settingAtPath,
    placeOfPage,
    rangeOf,
} from './protocol.ts';
import { DRAWER_FIELDS, PAGE_PATHS, SETTINGS } from './settings-index.js';
import { textString } from '@st/protocol/text';

test('gives each control kind its inputs', () => {
    for (const field of FIELDS) {
        if (field.kind === 'range' || field.kind === 'number') {
            if (field.min !== undefined && field.max !== undefined) expect(field.min, field.id).toBeLessThan(field.max);
            if (field.step !== undefined) expect(field.step, field.id).toBeGreaterThan(0);
        }
        if (field.kind === 'choice') expect(field.inputs?.length, field.id).toBe(field.options?.length);
        if (field.kind === 'select') expect(field.options?.length, field.id).toBeGreaterThan(0);
        expect(textString(field.label).length, field.id).toBeGreaterThan(0);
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
        label: SETTINGS['kobold/gui_settings']?.label,
        path: 'kai_settings.gui_settings',
        generic: true,
    });
    expect(settingAtPath('kai_settings.gui_settings')).toBe('kobold/gui_settings');
    expect(errorOf(gui!, 1, { min: undefined, max: undefined, step: undefined })).not.toBeNull();
    expect(errorOf(gui!, false, { min: undefined, max: undefined, step: undefined })).toBeNull();
    expect(fieldOfId(gui!.id)).toBe(gui);
    expect(fieldOfSetting('chat/temperature')?.generic).toBeUndefined();
    const unbound = Object.entries(SETTINGS).find(
        ([name, data]) =>
            data.control?.kind === 'toggle' && PAGE_PATHS[name] !== undefined && DRAWER_FIELDS[name] === undefined,
    )?.[0];
    const toggle = fieldOfSetting(unbound!)!;
    expect(toggle).toMatchObject({ kind: 'checkbox', generic: true, path: PAGE_PATHS[unbound!]![0] });
    expect(errorOf(toggle, true, { min: undefined, max: undefined, step: undefined })).toBeNull();
    expect(errorOf(toggle, 'on', { min: undefined, max: undefined, step: undefined })).not.toBeNull();
    const list = Object.entries(SETTINGS).find(([, data]) => data.control?.kind === 'list')?.[0];
    expect(fieldOfSetting(list!), 'no drawer input draws a list').toBeUndefined();
});

test('has a page place per page tag', () => {
    for (const tag of PAGE_TAGS) expect(PLACES[placeOfPage(tag)]).toEqual({ key: 'tags', contains: tag });
});

test('draws a page field under an id of its own, connection parts included', () => {
    const temperature = pageFieldOf('chat/temperature')!;
    expect(temperature).toMatchObject({ kind: 'range', path: 'oai_settings.temp_openai' });
    expect(temperature.id).not.toBe(fieldOfSetting('chat/temperature')!.id);
    expect(fieldOfId(temperature.id)).toBe(temperature);
    expect(pageFieldOf('connection/bypass_status_check')).toMatchObject({ kind: 'checkbox' });
    expect(pageFieldOf('connection/type')).toMatchObject({ kind: 'select', setting: 'connection/type' });
    expect(pageFieldOf('connection/mode')).toMatchObject({
        kind: 'select',
        backends: ['openrouter', 'openai_compatible'],
    });
    expect(pageFieldOf('connection/mode')?.path).toBeUndefined();
    expect(pageFieldOf('connection/url')).toMatchObject({ kind: 'text' });
    expect(pageFieldOf('connection/model')).toMatchObject({ kind: 'pick', source: 'models' });
    expect(pageFieldOf('connection/secret')).toMatchObject({ kind: 'pick', source: 'secrets' });
    expect(pageFieldOf('connection/horde/models')).toMatchObject({ kind: 'pick', source: 'horde-models', many: true });
    const model = pageFieldOf('connection/model')!;
    const none = { min: undefined, max: undefined, step: undefined };
    expect(errorOf(model, 'gpt-4o', none)).toBeNull();
    expect(errorOf(model, 4, none)).not.toBeNull();
    expect(errorOf(pageFieldOf('connection/horde/models')!, ['a'], none)).toBeNull();
    expect(errorOf(pageFieldOf('connection/horde/models')!, 'a', none)).not.toBeNull();
});
