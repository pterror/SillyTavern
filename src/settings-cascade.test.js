import { test } from 'node:test';
import assert from 'node:assert/strict';

import { ORDER_FIELD, combineList, editField, foldIntoBundle, levelOrder, resetGroup, resolveField } from './settings-cascade.js';

/** @type {Record<string, Record<string, unknown>>} */
const BUNDLES = {
    'preset:P': { temp: 1.0, top_p: 0.9, rep_pen: 1.1 },
    'preset:Q': { temp: 0.5, top_p: 0.5 },
    'instruct:ChatML': { input_sequence: '<|im_start|>user' },
    'theme:Dark': { blur: 10, font_scale: 1 },
};
/** @type {Record<string, Record<string, string>>} */
const PROFILES = { 'profile:Work': { preset: 'preset:Q', instruct: 'instruct:ChatML' } };
const GROUPS = { temp: 'preset', top_p: 'preset', rep_pen: 'preset', input_sequence: 'instruct', blur: 'theme', font_scale: 'theme' };
const KINDS = { blur: 'appearance', font_scale: 'appearance', background: 'background', tts_voice: 'browser' };

/** @type {import('./settings-cascade.js').Catalog} */
const catalog = {
    groupOf: field => GROUPS[field] ?? null,
    kindOf: field => /** @type {any} */ (KINDS[field] ?? 'generation'),
    bundle: ref => BUNDLES[ref],
    profile: ref => PROFILES[ref],
};

/**
 * @param {Partial<Record<string, Omit<import('./settings-cascade.js').LevelStatements, 'level'>>>} stated
 */
function levels(stated) {
    return ['tab', 'chat', 'character', 'device', 'user', 'default'].map(level => ({ level, ...stated[level] }));
}

test('takes a field from the closest level that states it', () => {
    const ls = levels({ user: { overrides: { temp: 0.7 } }, chat: { overrides: { temp: 0.2 } } });
    assert.deepEqual(resolveField(ls, 'temp', catalog), { value: 0.2, from: 'override', index: 1 });
});

test('prefers a closer bundle over a farther field override', () => {
    const ls = levels({ character: { bundles: { preset: 'preset:Q' } }, user: { overrides: { temp: 0.7 } } });
    assert.deepEqual(resolveField(ls, 'temp', catalog), { value: 0.5, from: 'bundle', bundle: 'preset:Q', index: 2 });
});

test('keeps the farther bundle for fields a closer override skips', () => {
    const ls = levels({ character: { overrides: { temp: 0.3 } }, user: { bundles: { preset: 'preset:P' } } });
    assert.equal(resolveField(ls, 'temp', catalog).value, 0.3);
    assert.deepEqual(resolveField(ls, 'top_p', catalog), { value: 0.9, from: 'bundle', bundle: 'preset:P', index: 4 });
});

test('prefers an override over the bundle at the same level', () => {
    const ls = levels({ user: { bundles: { preset: 'preset:P' }, overrides: { temp: 0.8 } } });
    assert.equal(resolveField(ls, 'temp', catalog).value, 0.8);
});

test('falls through a bundle without the field', () => {
    const ls = levels({ character: { bundles: { preset: 'preset:Q' } }, user: { bundles: { preset: 'preset:P' } } });
    assert.deepEqual(resolveField(ls, 'rep_pen', catalog), { value: 1.1, from: 'bundle', bundle: 'preset:P', index: 4 });
});

test('prefers a direct statement over the profile bundle at its level', () => {
    const viaProfile = levels({ user: { profile: 'profile:Work' } });
    assert.equal(resolveField(viaProfile, 'temp', catalog).value, 0.5);
    assert.equal(resolveField(viaProfile, 'input_sequence', catalog).value, '<|im_start|>user');
    const direct = levels({ user: { profile: 'profile:Work', bundles: { preset: 'preset:P' } } });
    assert.equal(resolveField(direct, 'temp', catalog).value, 1.0);
});

test('skips levels a field kind may not use', () => {
    const ls = levels({ chat: { overrides: { blur: 0 } }, character: { bundles: { theme: 'theme:Dark' } }, device: { overrides: { blur: 4 } } });
    assert.deepEqual(resolveField(ls, 'blur', catalog), { value: 4, from: 'override', index: 3 });
    const generation = levels({ device: { overrides: { temp: 0.1 } }, user: { overrides: { temp: 0.6 } } });
    assert.equal(resolveField(generation, 'temp', catalog).value, 0.6);
    assert.equal(resolveField(levels({ chat: { overrides: { background: 'b.png' } } }), 'background', catalog).value, 'b.png');
    assert.equal(resolveField(levels({ device: { overrides: { tts_voice: 'v' } } }), 'tts_voice', catalog).value, 'v');
});

test('reads the order as a setting per level or per field', () => {
    const order = ['tab', 'device', 'user', 'chat', 'character', 'default'];
    const everyField = levels({ device: { overrides: { [ORDER_FIELD]: order } }, chat: { overrides: { temp: 0.2 } }, user: { overrides: { temp: 0.9 } } });
    assert.equal(resolveField(everyField, 'temp', catalog).value, 0.9);
    const oneField = levels({
        user: { overrides: { [`${ORDER_FIELD}:temp`]: order, temp: 0.9, top_p: 0.4 } },
        character: { overrides: { temp: 0.2, top_p: 0.1 } },
    });
    assert.equal(resolveField(oneField, 'temp', catalog).value, 0.9);
    assert.equal(resolveField(oneField, 'top_p', catalog).value, 0.1);
});

test('puts the speaking character before the group', () => {
    const ls = [
        { level: 'tab' }, { level: 'chat' },
        { level: 'character', overrides: { temp: 0.3 } },
        { level: 'character', overrides: { temp: 0.6, top_p: 0.2 } },
        { level: 'device' }, { level: 'user' }, { level: 'default' },
    ];
    assert.equal(resolveField(ls, 'temp', catalog).value, 0.3);
    assert.equal(resolveField(ls, 'top_p', catalog).value, 0.2);
    assert.deepEqual(levelOrder(ls, 'temp', catalog), [0, 1, 2, 3, 5, 6]);
});

test('resolves to nothing when nothing is stated', () => {
    assert.deepEqual(resolveField(levels({}), 'temp', catalog), { value: undefined, index: -1, from: 'none' });
});

test('writes an edit to the supplying level or the user', () => {
    const ls = levels({ character: { overrides: { temp: 0.3 } }, default: { overrides: { top_p: 1 } } });
    assert.deepEqual(editField(ls, 'temp', 0.4, catalog), { op: 'set', index: 2, field: 'temp', value: 0.4 });
    assert.deepEqual(editField(ls, 'top_p', 0.5, catalog), { op: 'set', index: 4, field: 'top_p', value: 0.5 });
    const bundled = levels({ chat: { bundles: { preset: 'preset:P' } } });
    assert.deepEqual(editField(bundled, 'temp', 0.4, catalog), { op: 'set', index: 1, field: 'temp', value: 0.4 });
    assert.deepEqual(editField(ls, 'temp', 0.4, catalog, 4), { op: 'set', index: 4, field: 'temp', value: 0.4 });
    assert.throws(() => editField(ls, 'temp', 0.4, catalog, 5));
});

test('deletes an override equal to the inherited value', () => {
    const ls = levels({ chat: { overrides: { temp: 0.3 } }, user: { bundles: { preset: 'preset:P' } } });
    assert.deepEqual(editField(ls, 'temp', 1.0, catalog), { op: 'delete', index: 1, field: 'temp' });
    assert.equal(editField(ls, 'top_p', 0.9, catalog, 1), null);
    assert.equal(editField(ls, 'temp', 0.3, catalog), null);
});

test('folds level overrides into the preset on save and drops them on reset', () => {
    const user = { level: 'user', bundles: { preset: 'preset:P' }, overrides: { temp: 0.8, top_p: 0.9, input_sequence: 'x' } };
    assert.deepEqual(foldIntoBundle(user, 'preset', catalog), { bundle: 'preset:P', fields: { temp: 0.8 }, drop: ['temp', 'top_p'] });
    assert.equal(foldIntoBundle({ level: 'chat', overrides: { temp: 1 } }, 'preset', catalog), null);
    assert.deepEqual(resetGroup(user, 'preset', catalog), ['temp', 'top_p']);
});

test('merges combined lists with closer removals', () => {
    const chat = { items: ['chat-book'], minus: ['global-b'] };
    const character = { items: ['char-book', 'global-a'] };
    const user = { items: ['global-a', 'global-b'] };
    assert.deepEqual(combineList([chat, character, user]), ['global-a', 'char-book', 'chat-book']);
});
