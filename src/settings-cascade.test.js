import { test } from 'bun:test';
import assert from 'node:assert/strict';

import { LEVELS, ORDER, StaleStatements, VALUE, changed, covers, editField, metaAspect, nameIs, onAspect, orderOf, resolveField, singlesOf } from './settings-cascade.js';

/** @typedef {import('./settings-cascade.js').Statement} Statement */

/** @type {Record<string, import('./settings-cascade.js').Schema & Record<string, unknown>>} */
const SCHEMAS = {
    'view/tab': { editsAt: 'first', default: 'notes' },
    books: { combine: 'union' },
    look: { combine: 'merge', default: { a: 0, b: 0, c: 0 } },
    voices: { combine: 'all' },
    width: { reads: stored => (typeof stored === 'string' ? Number.parseInt(stored, 10) : stored) },
    temp: { tags: ['sampler'] },
    top_p: { tags: ['sampler'] },
    input: { default: 'USER: ' },
    system: { defaultFrom: 'input', default: '' },
    first: { defaultFrom: 'system' },
    loop_a: { defaultFrom: 'loop_b', default: 'a' },
    loop_b: { defaultFrom: 'loop_a', default: 'b' },
};

/** @type {import('./settings-cascade.js').Catalog} */
const catalog = { schemaOf: field => SCHEMAS[field] };

/**
 * Statements as a test writes them: each setting's value alone, then `order` and `on` for every setting.
 * @param {Record<string, unknown>} values
 * @param {{ order?: string[], on?: Record<string, boolean> }} [every]
 * @returns {Statement[]}
 */
function st(values, { order, on } = {}) {
    return [
        ...Object.entries(values).map(([field, value]) => ({ set: nameIs(field), aspect: VALUE, value })),
        ...(order ? [{ set: true, aspect: ORDER, value: order }] : []),
        ...Object.entries(on ?? {}).map(([id, value]) => ({ set: true, aspect: onAspect(id), value })),
    ];
}

/**
 * @param {Partial<Record<string, Statement[]>>} stated
 * @returns {import('./settings-cascade.js').Place[]}
 */
function places(stated) {
    return LEVELS.map(level => ({ level, statements: stated[level] ?? [] }));
}

const at = (/** @type {import('./settings-cascade.js').Place[]} */ ps, /** @type {string} */ level) => ps.findIndex(p => p.level === level);
const sampler = { key: 'tags', contains: 'sampler' };

test('predicates test any metadata key, combined with and, or and not', () => {
    const meta = { name: 'temp', tags: ['sampler'], type: 'number', label: 'Temperature' };
    assert.ok(covers(true, meta));
    assert.ok(!covers(false, meta));
    assert.ok(covers(nameIs('temp'), meta));
    assert.ok(covers({ has: 'tags' }, meta));
    assert.ok(covers({ key: 'tags', contains: 'sampler' }, meta));
    assert.ok(covers({ key: 'label', contains: 'Temp' }, meta));
    assert.ok(covers({ and: [{ key: 'type', equals: 'number' }, { not: nameIs('top_p') }] }, meta));
    assert.ok(covers({ or: [nameIs('x'), { has: 'label' }] }, meta));
    assert.ok(!covers({ key: 'missing', equals: undefined }, meta));
    assert.ok(!covers({ bogus: 1 }, meta), 'what isn’t a predicate covers nothing');
});

test('every level can state any setting, and the closest one wins', () => {
    for (const level of LEVELS) {
        const r = resolveField(places({ [level]: st({ temp: 0.2 }), user: st({ temp: level === 'user' ? 0.2 : 0.9 }) }), 'temp', catalog);
        assert.equal(r.value, 0.2);
        assert.equal(r.level, level);
    }
});

test('within a level, the first statement covering the setting gives its value', () => {
    const ps = places({ user: [{ set: sampler, aspect: VALUE, value: 0.5 }, ...st({ temp: 0.9 })] });
    assert.equal(resolveField(ps, 'temp', catalog).value, 0.5);
    assert.equal(resolveField(ps, 'top_p', catalog).value, 0.5);
    assert.equal(resolveField(ps, 'width', catalog).value, undefined);
    const edited = places({ user: changed(ps[at(ps, 'user')].statements, { set: { temp: 0.7 } }) });
    assert.equal(resolveField(edited, 'temp', catalog).value, 0.7, 'an edit of one setting goes first');
    assert.equal(resolveField(edited, 'top_p', catalog).value, 0.5, 'the shared value stays');
    assert.equal(edited[at(edited, 'user')].statements?.length, 2, 'it replaced the setting’s own statement');
});

test('the answer names the level, place and statement that supplied the value', () => {
    const ps = [
        { level: 'chat' },
        { level: 'bookmarks', id: 'b1' },
        { level: 'bookmarks', id: 'b2', statements: st({ x: 1, temp: 0.4 }) },
        { level: 'character', id: 'character:a.png', statements: st({ temp: 0.3 }) },
        { level: 'user' },
    ];
    const r = resolveField(ps, 'temp', catalog);
    assert.deepEqual([r.value, r.level, r.place, r.from, r.index, r.statement], [0.4, 'bookmarks', 'b2', 'override', 2, 1]);
    const none = resolveField(ps, 'nothing', catalog);
    assert.deepEqual([none.value, none.level, none.from, none.index], [undefined, 'none', 'none', -1]);
    const byDefault = resolveField(ps, 'view/tab', catalog);
    assert.deepEqual([byDefault.value, byDefault.level, byDefault.from], ['notes', 'default', 'default']);
});

test('an order statement orders the settings of its set; the first covering one wins', () => {
    const userFirst = ['user', 'tab'];
    const ps = places({
        device: [{ set: sampler, aspect: ORDER, value: userFirst }],
        chat: st({ temp: 0.2, other: 1 }),
        user: st({ temp: 0.9, other: 2 }),
    });
    const r = resolveField(ps, 'temp', catalog);
    assert.equal(r.value, 0.9);
    assert.deepEqual(r.order.order, ['user', 'tab', 'chat', 'bookmarks', 'character', 'world', 'device']);
    assert.equal(resolveField(ps, 'other', catalog).value, 1);
    const specific = places({ device: [{ set: nameIs('temp'), aspect: ORDER, value: ['chat'] }, { set: sampler, aspect: ORDER, value: userFirst }], chat: st({ temp: 0.2 }), user: st({ temp: 0.9 }) });
    assert.equal(resolveField(specific, 'temp', catalog).value, 0.2);
});

test('an id that is no level stays in the order and does nothing; unlisted levels follow in the shipped order', () => {
    const o = orderOf(places({ user: st({}, { order: ['someday', 'device', 'chat'] }) }), 'temp', catalog);
    assert.deepEqual(o.order, ['someday', 'device', 'chat', 'tab', 'bookmarks', 'character', 'world', 'user']);
});

test('a switch turns a level off for its set without moving it; switched on again it is where it was', () => {
    const order = ['user', 'chat'];
    const off = places({ device: [...st({}, { order }), { set: nameIs('theme'), aspect: onAspect('user'), value: false }], chat: st({ theme: 'chat' }), user: st({ theme: 'mine' }) });
    const r = resolveField(off, 'theme', catalog);
    assert.equal(r.value, 'chat');
    assert.equal(r.order.order[0], 'user');
    const back = places({ device: [...st({}, { order }), { set: nameIs('theme'), aspect: onAspect('user'), value: true }], chat: st({ theme: 'chat' }), user: st({ theme: 'mine' }) });
    assert.equal(resolveField(back, 'theme', catalog).value, 'mine');
});

test('the order resolves itself to a fixed point, read again along each order it gives', () => {
    const ps = places({
        chat: st({}, { order: ['tab', 'device', 'user'] }),
        device: st({}, { order: ['device', 'user', 'chat'] }),
        user: st({ temp: 1 }),
    });
    const o = orderOf(ps, 'temp', catalog);
    assert.deepEqual(o.order.slice(0, 3), ['device', 'user', 'chat']);
    assert.equal(o.steps.length, 3);
    assert.equal(o.cycle, null);
});

test('an order that repeats without being a fixed point stops at its first repeat, and names the cycle', () => {
    const ps = places({ chat: st({}, { order: ['device'] }), device: st({}, { order: ['chat'] }) });
    const o = orderOf(ps, 'temp', catalog);
    assert.deepEqual(o.order[0], 'device');
    assert.ok(o.cycle);
    assert.deepEqual(o.cycle.map(s => s.order[0]), ['device', 'chat']);
    assert.deepEqual(o.steps.map(s => s.order[0]), ['tab', 'device', 'chat', 'device']);
});

test('switches resolve along the same fixed point, each one as the closest place covering the setting has it', () => {
    const ps = places({
        chat: st({ x: 'chat' }, { on: { device: false } }),
        device: st({ x: 'device' }, { on: { world: false, device: true } }),
        world: st({ x: 'world' }),
    });
    const o = orderOf(ps, 'x', catalog);
    assert.deepEqual(o.on, { device: false }, 'a level switched off switches nothing');
    assert.equal(o.cycle, null);
    assert.equal(resolveField(ps, 'x', catalog).value, 'chat');
    const both = places({ chat: st({}, { on: { tab: false } }), user: st({}, { on: { world: false } }) });
    assert.deepEqual(orderOf(both, 'x', catalog).on, { tab: false, world: false }, 'switches stated at several places combine');
});

test('metadata statements give settings metadata, which predicates then test, in the same fixed point', () => {
    const ps = places({
        user: [
            { set: { key: 'tags', contains: 'mine' }, aspect: VALUE, value: 7 },
            { set: nameIs('width'), aspect: metaAspect('tags'), value: ['mine'] },
        ],
    });
    const r = resolveField(ps, 'width', catalog);
    assert.equal(r.value, 7);
    assert.deepEqual(r.order.meta.tags, ['mine']);
    assert.equal(resolveField(ps, 'temp', catalog).value, undefined, 'its own metadata unchanged');
    const ordered = places({ device: [{ set: nameIs('x'), aspect: metaAspect('order'), value: ['user', 'device', 'chat'] }], chat: st({ x: 'chat' }), user: st({ x: 'user' }) });
    assert.equal(resolveField(ordered, 'x', catalog).value, 'user', 'a default order given as metadata');
});

test('statements combine as the schema says', () => {
    const ps = places({
        chat: st({ books: { items: ['chat-book'], minus: ['global-b'] }, look: { a: 1 }, voices: 'v1' }),
        character: st({ books: ['char-book', 'global-a'], look: { a: 2, b: 2 } }),
        user: st({ books: ['global-a', 'global-b'], voices: 'v2' }),
    });
    assert.deepEqual(resolveField(ps, 'books', catalog).value, ['global-a', 'char-book', 'chat-book']);
    assert.deepEqual(resolveField(ps, 'look', catalog).value, { a: 1, b: 2, c: 0 });
    assert.deepEqual(resolveField(ps, 'voices', catalog).all?.map(s => [s.value, s.level]), [['v1', 'chat'], ['v2', 'user']]);
});

test('a default derived from another setting is that setting’s value at the same places, through a chain', () => {
    assert.equal(resolveField(places({}), 'system', catalog).value, 'USER: ');
    const ps = places({ chat: st({ input: '<|user|>' }), user: st({ input: 'U: ' }) });
    const derived = resolveField(ps, 'first', catalog);
    assert.deepEqual([derived.value, derived.from, derived.derivedFrom], ['<|user|>', 'default', 'system']);
    assert.equal(resolveField(places({ user: st({ system: '' }) }), 'first', catalog).value, '', 'a stated empty value is no fallback');
    assert.equal(resolveField(places({ chat: st({ input: 'C: ' }) }), 'system', catalog, { within: place => place.level !== 'chat' }).value, 'USER: ', 'derived within the same places');
    const metaStated = places({ user: [{ set: nameIs('input'), aspect: metaAspect('defaultFrom'), value: 'system' }] });
    assert.equal(resolveField(metaStated, 'input', catalog).value, '', 'a stated defaultFrom is read; coming back, it ends at the default of the setting it came back to');
    assert.equal(resolveField(places({}), 'loop_a', catalog).value, 'b', 'a chain coming back ends at the default of the setting it came back to');
    const edit = editField(places({}), 'system', 'USER: ', catalog);
    assert.equal(edit, null, 'an edit to the derived value states nothing');
});

test('a schema’s reads turns a stored older shape into the current one, leaving the statement as stored', () => {
    const ps = places({ device: st({ width: '320' }) });
    assert.equal(resolveField(ps, 'width', catalog).value, 320);
    assert.equal(singlesOf(ps[at(ps, 'device')]).width, '320');
});

test('an edit goes to the place given, the supplying place, or where the schema sends an unstated one', () => {
    const ps = places({ character: st({ temp: 0.3 }) });
    assert.deepEqual(editField(ps, 'temp', 0.4, catalog), { op: 'set', index: at(ps, 'character'), field: 'temp', value: 0.4 });
    assert.deepEqual(editField(ps, 'top_p', 0.5, catalog), { op: 'set', index: at(ps, 'user'), field: 'top_p', value: 0.5 });
    assert.deepEqual(editField(ps, 'view/tab', 'greeting', catalog), { op: 'set', index: at(ps, 'tab'), field: 'view/tab', value: 'greeting' });
    const tabOff = places({ user: [{ set: nameIs('view/tab'), aspect: onAspect('tab'), value: false }] });
    assert.equal(editField(tabOff, 'view/tab', 'greeting', catalog)?.index, at(tabOff, 'chat'));
    assert.deepEqual(editField(ps, 'temp', 0.4, catalog, at(ps, 'device')), { op: 'set', index: at(ps, 'device'), field: 'temp', value: 0.4 });
});

test('an edit to what the place would otherwise give removes its statement', () => {
    const ps = places({ chat: st({ temp: 0.3 }), user: st({ temp: 1.0, top_p: 0.9 }) });
    assert.deepEqual(editField(ps, 'temp', 1.0, catalog), { op: 'delete', index: at(ps, 'chat'), field: 'temp' });
    assert.equal(editField(ps, 'top_p', 0.9, catalog, at(ps, 'chat')), null);
    assert.equal(editField(ps, 'temp', 0.3, catalog), null);
    const shared = places({ user: [{ set: sampler, aspect: VALUE, value: 0.5 }] });
    assert.deepEqual(editField(shared, 'temp', 0.6, catalog), { op: 'set', index: at(shared, 'user'), field: 'temp', value: 0.6 }, 'a setting a shared statement covers gets its own');
    assert.equal(editField(shared, 'temp', 0.5, catalog), null);
});

/** @type {Record<string, Statement[]>} */
const PRESETS = {
    Warm: st({ temp: 1.5, top_p: 0.95 }),
    Cool: st({ temp: 0.3 }),
    Base: st({ rep_pen: 1.2, top_p: 0.8 }),
    Stack: st({ temp: 0.7 }, { on: { 'preset:Base': true } }),
    Loop: st({}, { on: { 'preset:Stack': true, 'preset:Loop': true } }),
    Sorted: st({}, { order: ['user', 'preset:Sorted', 'chat'] }),
};
/** @type {import('./settings-cascade.js').Catalog} */
const withPresets = { ...catalog, preset: key => PRESETS[key] };
const on = (/** @type {string[]} */ ...keys) => Object.fromEntries(keys.map(key => [`preset:${key}`, true]));

test('a preset is read when switched on, after every level, the closest switch of each one winning', () => {
    const ps = places({ chat: st({}, { on: on('Cool') }), user: st({ top_p: 0.5 }, { on: on('Warm') }) });
    const order = orderOf(ps, 'temp', withPresets);
    assert.deepEqual(order.order, ['tab', 'chat', 'bookmarks', 'character', 'world', 'device', 'user', 'preset:Cool', 'preset:Warm']);
    const r = resolveField(ps, 'temp', withPresets);
    assert.deepEqual([r.value, r.level, r.place], [0.3, 'preset', 'Cool']);
    assert.equal(resolveField(ps, 'top_p', withPresets).value, 0.5, 'a level wins over a preset');
    const offAtChat = places({ chat: st({}, { on: { 'preset:Warm': false } }), user: st({}, { on: on('Warm', 'Cool') }) });
    assert.deepEqual(orderOf(offAtChat, 'temp', withPresets).presets, ['Cool']);
    assert.equal(resolveField(offAtChat, 'temp', withPresets).value, 0.3);
    assert.equal(resolveField(places({ user: st({ temp: 0.1 }) }), 'temp', withPresets).value, 0.1, 'a preset nobody switches on isn’t read');
    const forSamplers = places({ user: [{ set: sampler, aspect: onAspect('preset:Base'), value: true }] });
    assert.equal(resolveField(forSamplers, 'top_p', withPresets).value, 0.8, 'switched on for a set');
    assert.equal(resolveField(forSamplers, 'rep_pen', withPresets).value, undefined, 'and only for it');
});

test('presets a preset switches on follow it, through the same fixed point', () => {
    const ps = places({ user: st({}, { on: on('Stack', 'Warm') }) });
    assert.deepEqual(orderOf(ps, 'temp', withPresets).order.slice(-4), ['user', 'preset:Stack', 'preset:Warm', 'preset:Base']);
    assert.equal(resolveField(ps, 'rep_pen', withPresets).value, 1.2);
    assert.equal(resolveField(ps, 'top_p', withPresets).value, 0.95);
});

test('a stated order places a preset; one it lists that isn’t on does nothing', () => {
    const placed = places({ user: st({ temp: 0.1 }, { order: ['preset:Warm', 'chat', 'preset:Gone'], on: on('Warm') }) });
    const order = orderOf(placed, 'temp', withPresets);
    assert.deepEqual(order.order.slice(0, 3), ['preset:Warm', 'chat', 'preset:Gone']);
    assert.equal(resolveField(placed, 'temp', withPresets).value, 1.5);
});

test('a preset’s own order is read in the same fixed point; a preset switching itself on stops at the repeat', () => {
    const sorted = places({ chat: st({ temp: 0.4 }), user: st({ temp: 0.6 }, { on: on('Sorted') }) });
    const order = orderOf(sorted, 'temp', withPresets);
    assert.deepEqual(order.order.slice(0, 3), ['user', 'preset:Sorted', 'chat']);
    assert.equal(order.cycle, null);
    assert.equal(resolveField(sorted, 'temp', withPresets).value, 0.6);
    const loop = places({ user: st({}, { on: on('Loop') }) });
    assert.deepEqual(orderOf(loop, 'temp', withPresets).presets, ['Loop', 'Stack', 'Base']);
    assert.equal(resolveField(loop, 'temp', withPresets).value, 0.7);
});

test('a preset switched on that isn’t there does nothing; one viewed is read though off', () => {
    const ps = places({ user: st({ temp: 0.2 }, { on: on('Missing') }) });
    const order = orderOf(ps, 'temp', withPresets);
    assert.equal(order.order.at(-1), 'preset:Missing');
    assert.equal(order.read.length, ps.length);
    assert.equal(resolveField(ps, 'temp', withPresets).value, 0.2);
    const viewed = resolveField(places({}), 'temp', { ...withPresets, viewing: ['Cool'] });
    assert.deepEqual([viewed.value, viewed.place], [0.3, 'Cool']);
});

test('an edit goes to the preset supplying the value, its index past the places given', () => {
    const ps = places({ user: st({}, { on: on('Warm') }) });
    const change = editField(ps, 'temp', 1.1, withPresets);
    assert.deepEqual(change, { op: 'set', index: ps.length, field: 'temp', value: 1.1 });
    assert.equal(orderOf(ps, 'temp', withPresets).read[ps.length].id, 'Warm');
    const userOver = places({ user: st({ temp: 0.9 }, { on: on('Warm') }) });
    assert.deepEqual(editField(userOver, 'temp', 1.5, withPresets), { op: 'delete', index: at(userOver, 'user'), field: 'temp' });
    assert.equal(editField(ps, 'temp', 1.5, withPresets, ps.length), null);
});

test('a value read within some places only still has the order and presets every place switches on', () => {
    const ps = places({ chat: st({ temp: 0.4 }), user: st({ temp: 0.1 }, { on: on('Warm') }) });
    const r = resolveField(ps, 'temp', withPresets, { within: place => place.level === 'preset' || place.level === 'chat' });
    assert.equal(r.value, 0.4);
    const presetOnly = resolveField(ps, 'temp', withPresets, { within: place => place.level === 'preset' });
    assert.deepEqual([presetOnly.value, presetOnly.place], [1.5, 'Warm']);
});

test('a change puts statements first, replacing the same set and aspect, and removes what it names', () => {
    const before = [...st({ a: 1, b: 2 }), { set: sampler, aspect: VALUE, value: 0.5 }];
    const after = changed(before, { set: { b: 3 }, delete: ['a'], put: [{ set: sampler, aspect: VALUE, value: 0.6 }] });
    assert.deepEqual(after, [{ set: sampler, aspect: VALUE, value: 0.6 }, ...st({ b: 3 })]);
    assert.deepEqual(changed(after, { remove: [{ set: sampler, aspect: VALUE }] }), st({ b: 3 }));
});

test('a list edit moves or takes away a statement only where it was seen', () => {
    const [a, b, c] = ['a', 'b', 'c'].map(name => ({ set: nameIs(name), aspect: VALUE, value: 1 }));
    assert.deepEqual(changed([a, b, c], { list: { move: { from: 0, to: 2, saw: a } } }), [b, c, a]);
    assert.deepEqual(changed([a, b, c], { list: { remove: { at: 1, saw: b } } }), [a, c]);
    assert.throws(() => changed([a, b, c], { list: { remove: { at: 1, saw: a } } }), StaleStatements);
    assert.throws(() => changed([a, b, c], { list: { remove: { at: 1, saw: { ...b, value: 2 } } } }), StaleStatements);
    assert.throws(() => changed([a, b], { list: { move: { from: 0, to: 5, saw: a } } }), StaleStatements);
    const put = { set: nameIs('d'), aspect: VALUE, value: 0 };
    assert.deepEqual(changed([a, b], { list: { remove: { at: 0, saw: a } }, put: [put] }), [put, b]);
});

test('a cycle names the statements that cover the setting in some of its orders and not in others', () => {
    const ps = places({ chat: st({}, { order: ['device'] }), device: st({}, { order: ['chat'] }), user: st({ temp: 1 }) });
    const o = orderOf(ps, 'temp', catalog);
    assert.deepEqual(o.cycling.map(c => [c.level, c.at, c.statement.aspect]).sort(), [['chat', 0, 'order'], ['device', 0, 'order']]);
    const settled = orderOf(places({ user: st({ temp: 1 }, { order: ['user'] }) }), 'temp', catalog);
    assert.deepEqual(settled.cycling, []);
});
