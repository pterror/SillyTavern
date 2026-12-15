import { test } from 'bun:test';
import assert from 'node:assert/strict';

import { LEVELS, editField, orderOf, resolveField } from './settings-cascade.js';

/** @type {Record<string, import('./settings-cascade.js').Schema>} */
const SCHEMAS = {
    'view/tab': { editsAt: 'first', default: 'notes' },
    books: { combine: 'union' },
    look: { combine: 'merge', default: { a: 0, b: 0, c: 0 } },
    voices: { combine: 'all' },
    width: { reads: stored => (typeof stored === 'string' ? Number.parseInt(stored, 10) : stored) },
};

/** @type {import('./settings-cascade.js').Catalog} */
const catalog = { schemaOf: field => SCHEMAS[field] };

/**
 * @param {Partial<Record<string, Omit<import('./settings-cascade.js').Place, 'level'>>>} stated
 * @returns {import('./settings-cascade.js').Place[]}
 */
function places(stated) {
    return LEVELS.map(level => ({ level, ...stated[level] }));
}

const at = (/** @type {import('./settings-cascade.js').Place[]} */ ps, /** @type {string} */ level) => ps.findIndex(p => p.level === level);

test('every level can state any setting, and the closest one wins', () => {
    for (const level of LEVELS) {
        const r = resolveField(places({ [level]: { overrides: { temp: 0.2 } }, user: { overrides: { temp: level === 'user' ? 0.2 : 0.9 } } }), 'temp', catalog);
        assert.equal(r.value, 0.2);
        assert.equal(r.level, level);
    }
});

test('the answer names the level and place that supplied the value', () => {
    const ps = [
        { level: 'chat' },
        { level: 'bookmarks', id: 'b1' },
        { level: 'bookmarks', id: 'b2', overrides: { temp: 0.4 } },
        { level: 'character', id: 'character:a.png', overrides: { temp: 0.3 } },
        { level: 'user' },
    ];
    const r = resolveField(ps, 'temp', catalog);
    assert.deepEqual([r.value, r.level, r.place, r.from, r.index], [0.4, 'bookmarks', 'b2', 'override', 2]);
    const none = resolveField(ps, 'nothing', catalog);
    assert.deepEqual([none.value, none.level, none.from, none.index], [undefined, 'none', 'none', -1]);
    const byDefault = resolveField(ps, 'view/tab', catalog);
    assert.deepEqual([byDefault.value, byDefault.level, byDefault.from], ['notes', 'default', 'default']);
});

test('order/ states the order for one setting or a prefix; the most specific name at the closest place wins', () => {
    const userFirst = ['user', 'tab'];
    const ps = places({
        device: { overrides: { 'order/generation/': userFirst } },
        chat: { overrides: { 'generation/temp': 0.2, 'look/x': 1 } },
        user: { overrides: { 'generation/temp': 0.9, 'look/x': 2 } },
    });
    const r = resolveField(ps, 'generation/temp', catalog);
    assert.equal(r.value, 0.9);
    assert.deepEqual(r.order.order, ['user', 'tab', 'chat', 'bookmarks', 'character', 'world', 'device']);
    assert.equal(resolveField(ps, 'look/x', catalog).value, 1);
    const specific = places({ device: { overrides: { 'order/generation/temp': ['chat'], 'order/generation/': userFirst } }, chat: { overrides: { 'generation/temp': 0.2 } }, user: { overrides: { 'generation/temp': 0.9 } } });
    assert.equal(resolveField(specific, 'generation/temp', catalog).value, 0.2);
});

test('an id that is no level stays in the order and does nothing; unlisted levels follow in the shipped order', () => {
    const o = orderOf(places({ user: { overrides: { 'order/': ['someday', 'device', 'chat'] } } }), 'temp', catalog);
    assert.deepEqual(o.order, ['someday', 'device', 'chat', 'tab', 'bookmarks', 'character', 'world', 'user']);
});

test('on/ switches a level off without moving it; switched on again it is where it was', () => {
    const order = ['user', 'chat'];
    const off = places({ device: { overrides: { 'order/': order, 'on/theme': { user: false } } }, chat: { overrides: { theme: 'chat' } }, user: { overrides: { theme: 'mine' } } });
    const r = resolveField(off, 'theme', catalog);
    assert.equal(r.value, 'chat');
    assert.equal(r.order.order[0], 'user');
    const back = places({ device: { overrides: { 'order/': order, 'on/theme': { user: true } } }, chat: { overrides: { theme: 'chat' } }, user: { overrides: { theme: 'mine' } } });
    assert.equal(resolveField(back, 'theme', catalog).value, 'mine');
});

test('order/ resolves itself to a fixed point, read again along each order it gives', () => {
    const ps = places({
        chat: { overrides: { 'order/': ['tab', 'device', 'user'] } },
        device: { overrides: { 'order/': ['device', 'user', 'chat'] } },
        user: { overrides: { temp: 1 } },
    });
    const o = orderOf(ps, 'temp', catalog);
    assert.deepEqual(o.order.slice(0, 3), ['device', 'user', 'chat']);
    assert.equal(o.steps.length, 3);
    assert.equal(o.cycle, null);
});

test('an order that repeats without being a fixed point stops at its first repeat, and names the cycle', () => {
    const ps = places({
        chat: { overrides: { 'order/': ['device'] } },
        device: { overrides: { 'order/': ['chat'] } },
    });
    const o = orderOf(ps, 'temp', catalog);
    assert.deepEqual(o.order[0], 'device');
    assert.ok(o.cycle);
    assert.deepEqual(o.cycle.map(s => s.order[0]), ['device', 'chat']);
    assert.deepEqual(o.steps.map(s => s.order[0]), ['tab', 'device', 'chat', 'device']);
});

test('on/ for the order’s own levels resolves along the same fixed point, each switch as the closest place has it', () => {
    const ps = places({
        chat: { overrides: { 'on/': { device: false }, x: 'chat' } },
        device: { overrides: { 'on/': { world: false, device: true }, x: 'device' } },
        world: { overrides: { x: 'world' } },
    });
    const o = orderOf(ps, 'x', catalog);
    assert.deepEqual(o.on, { device: false }, 'a level switched off switches nothing');
    assert.equal(o.cycle, null);
    assert.equal(resolveField(ps, 'x', catalog).value, 'chat');
    const both = places({ chat: { overrides: { 'on/': { tab: false } } }, user: { overrides: { 'on/': { world: false } } } });
    assert.deepEqual(orderOf(both, 'x', catalog).on, { tab: false, world: false }, 'switches stated at several places combine');
});

test('statements combine as the schema says', () => {
    const ps = places({
        chat: { overrides: { books: { items: ['chat-book'], minus: ['global-b'] }, look: { a: 1 }, voices: 'v1' } },
        character: { overrides: { books: ['char-book', 'global-a'], look: { a: 2, b: 2 } } },
        user: { overrides: { books: ['global-a', 'global-b'], voices: 'v2' } },
    });
    assert.deepEqual(resolveField(ps, 'books', catalog).value, ['global-a', 'char-book', 'chat-book']);
    assert.deepEqual(resolveField(ps, 'look', catalog).value, { a: 1, b: 2, c: 0 });
    assert.deepEqual(resolveField(ps, 'voices', catalog).all?.map(s => [s.value, s.level]), [['v1', 'chat'], ['v2', 'user']]);
});

test('a schema’s reads turns a stored older shape into the current one, leaving the statement as stored', () => {
    const ps = places({ device: { overrides: { width: '320' } } });
    assert.equal(resolveField(ps, 'width', catalog).value, 320);
    assert.equal(ps[at(ps, 'device')].overrides?.width, '320');
});

test('an edit goes to the place given, the supplying place, or where the schema sends an unstated one', () => {
    const ps = places({ character: { overrides: { temp: 0.3 } } });
    assert.deepEqual(editField(ps, 'temp', 0.4, catalog), { op: 'set', index: at(ps, 'character'), field: 'temp', value: 0.4 });
    assert.deepEqual(editField(ps, 'top_p', 0.5, catalog), { op: 'set', index: at(ps, 'user'), field: 'top_p', value: 0.5 });
    assert.deepEqual(editField(ps, 'view/tab', 'greeting', catalog), { op: 'set', index: at(ps, 'tab'), field: 'view/tab', value: 'greeting' });
    const tabOff = places({ user: { overrides: { 'on/view/': { tab: false } } } });
    assert.equal(editField(tabOff, 'view/tab', 'greeting', catalog)?.index, at(tabOff, 'chat'));
    assert.deepEqual(editField(ps, 'temp', 0.4, catalog, at(ps, 'device')), { op: 'set', index: at(ps, 'device'), field: 'temp', value: 0.4 });
});

test('an edit to what the place would inherit removes its statement', () => {
    const ps = places({ chat: { overrides: { temp: 0.3 } }, user: { overrides: { temp: 1.0, top_p: 0.9 } } });
    assert.deepEqual(editField(ps, 'temp', 1.0, catalog), { op: 'delete', index: at(ps, 'chat'), field: 'temp' });
    assert.equal(editField(ps, 'top_p', 0.9, catalog, at(ps, 'chat')), null);
    assert.equal(editField(ps, 'temp', 0.3, catalog), null);
});

/** @type {Record<string, Record<string, unknown>>} */
const PRESETS = {
    Warm: { temp: 1.5, top_p: 0.95 },
    Cool: { temp: 0.3 },
    Base: { rep_pen: 1.2, top_p: 0.8 },
    Stack: { 'on/': { 'preset:Base': true }, temp: 0.7 },
    Loop: { 'on/': { 'preset:Stack': true, 'preset:Loop': true } },
    Sorted: { 'order/': ['user', 'preset:Sorted', 'chat'] },
};
/** @type {import('./settings-cascade.js').Catalog} */
const withPresets = { ...catalog, preset: key => PRESETS[key] };
const on = (/** @type {string[]} */ ...keys) => Object.fromEntries(keys.map(key => [`preset:${key}`, true]));

test('a preset is read when on/ switches it on, after every level, the closest switch of each one winning', () => {
    const ps = places({ chat: { overrides: { 'on/': on('Cool') } }, user: { overrides: { 'on/': on('Warm'), top_p: 0.5 } } });
    const order = orderOf(ps, 'temp', withPresets);
    assert.deepEqual(order.order, ['tab', 'chat', 'bookmarks', 'character', 'world', 'device', 'user', 'preset:Cool', 'preset:Warm']);
    const r = resolveField(ps, 'temp', withPresets);
    assert.deepEqual([r.value, r.level, r.place], [0.3, 'preset', 'Cool']);
    assert.equal(resolveField(ps, 'top_p', withPresets).value, 0.5, 'a level wins over a preset');
    const offAtChat = places({ chat: { overrides: { 'on/': { 'preset:Warm': false } } }, user: { overrides: { 'on/': on('Warm', 'Cool') } } });
    assert.deepEqual(orderOf(offAtChat, 'temp', withPresets).presets, ['Cool']);
    assert.equal(resolveField(offAtChat, 'temp', withPresets).value, 0.3);
    assert.equal(resolveField(places({ user: { overrides: { temp: 0.1 } } }), 'temp', withPresets).value, 0.1, 'a preset nobody switches on isn’t read');
});

test('presets a preset switches on follow it, through the same fixed point', () => {
    const ps = places({ user: { overrides: { 'on/': on('Stack', 'Warm') } } });
    assert.deepEqual(orderOf(ps, 'temp', withPresets).order.slice(-4), ['user', 'preset:Stack', 'preset:Warm', 'preset:Base']);
    assert.equal(resolveField(ps, 'rep_pen', withPresets).value, 1.2);
    assert.equal(resolveField(ps, 'top_p', withPresets).value, 0.95);
});

test('a stated order places a preset; one it lists that isn’t on does nothing', () => {
    const placed = places({ user: { overrides: { 'order/': ['preset:Warm', 'chat', 'preset:Gone'], 'on/': on('Warm'), temp: 0.1 } } });
    const order = orderOf(placed, 'temp', withPresets);
    assert.deepEqual(order.order.slice(0, 3), ['preset:Warm', 'chat', 'preset:Gone']);
    assert.equal(resolveField(placed, 'temp', withPresets).value, 1.5);
});

test('a preset’s own order is read in the same fixed point; a preset switching itself on stops at the repeat', () => {
    const sorted = places({ chat: { overrides: { temp: 0.4 } }, user: { overrides: { 'on/': on('Sorted'), temp: 0.6 } } });
    const order = orderOf(sorted, 'temp', withPresets);
    assert.deepEqual(order.order.slice(0, 3), ['user', 'preset:Sorted', 'chat']);
    assert.equal(order.cycle, null);
    assert.equal(resolveField(sorted, 'temp', withPresets).value, 0.6);
    const loop = places({ user: { overrides: { 'on/': on('Loop') } } });
    assert.deepEqual(orderOf(loop, 'temp', withPresets).presets, ['Loop', 'Stack', 'Base']);
    assert.equal(resolveField(loop, 'temp', withPresets).value, 0.7);
});

test('a preset switched on that isn’t there does nothing; one viewed is read though off', () => {
    const ps = places({ user: { overrides: { 'on/': on('Missing'), temp: 0.2 } } });
    const order = orderOf(ps, 'temp', withPresets);
    assert.equal(order.order.at(-1), 'preset:Missing');
    assert.equal(order.read.length, ps.length);
    assert.equal(resolveField(ps, 'temp', withPresets).value, 0.2);
    const viewed = resolveField(places({}), 'temp', { ...withPresets, viewing: ['Cool'] });
    assert.deepEqual([viewed.value, viewed.place], [0.3, 'Cool']);
});

test('an edit goes to the preset supplying the value, its index past the places given', () => {
    const ps = places({ user: { overrides: { 'on/': on('Warm') } } });
    const change = editField(ps, 'temp', 1.1, withPresets);
    assert.deepEqual(change, { op: 'set', index: ps.length, field: 'temp', value: 1.1 });
    assert.equal(orderOf(ps, 'temp', withPresets).read[ps.length].id, 'Warm');
    const userOver = places({ user: { overrides: { 'on/': on('Warm'), temp: 0.9 } } });
    assert.deepEqual(editField(userOver, 'temp', 1.5, withPresets), { op: 'delete', index: at(userOver, 'user'), field: 'temp' });
    assert.equal(editField(ps, 'temp', 1.5, withPresets, ps.length), null);
});

test('a value read within some places only still has the order and presets every place switches on', () => {
    const ps = places({ chat: { overrides: { temp: 0.4 } }, user: { overrides: { 'on/': on('Warm'), temp: 0.1 } } });
    const r = resolveField(ps, 'temp', withPresets, { within: place => place.level === 'preset' || place.level === 'chat' });
    assert.equal(r.value, 0.4);
    const presetOnly = resolveField(ps, 'temp', withPresets, { within: place => place.level === 'preset' });
    assert.deepEqual([presetOnly.value, presetOnly.place], [1.5, 'Warm']);
});
