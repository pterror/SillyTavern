import { test } from 'bun:test';
import assert from 'node:assert/strict';

import { PAGE_PATHS, PLACES, SETTINGS } from '../../packages/features/settings/settings-index.js';
import { membersOf, touchedBy } from './interface-places.js';
import * as BACKGROUNDS from '@st/backgrounds/protocol';
import * as PERSONAS from '@st/personas/protocol';

const names = Object.keys(SETTINGS);
const shipped = (/** @type {string} */ name) => ({ ...SETTINGS[name], name });

test('background/* and persona/* options match BACKGROUNDS and PERSONAS', () => {
    const control = (/** @type {string} */ name) => SETTINGS[name].control;
    const values = (/** @type {string} */ name) => {
        const shown = control(name);
        return shown?.kind === 'choice' ? shown.options.map(option => option.value) : undefined;
    };
    const bounds = (/** @type {string} */ name) => {
        const shown = control(name);
        return shown?.kind === 'range' || shown?.kind === 'number' ? [shown.min, shown.max] : undefined;
    };
    assert.deepEqual(values('background/fitting'), [...BACKGROUNDS.FITTINGS]);
    assert.deepEqual(values('background/sort_order'), [...BACKGROUNDS.SORT_ORDERS]);
    assert.deepEqual(bounds('background/tile_size'), [BACKGROUNDS.TILE_SIZE.min, BACKGROUNDS.TILE_SIZE.max]);
    assert.deepEqual(values('persona/sort_order'), [...PERSONAS.SORT_ORDERS]);
    assert.deepEqual(bounds('persona/tile_size'), [PERSONAS.TILE_SIZE.min, PERSONAS.TILE_SIZE.max]);
    const paths = (/** @type {string} */ prefix) => names.filter(name => name.startsWith(prefix)).map(name => PAGE_PATHS[name]?.[0]);
    for (const field of BACKGROUNDS.OPTION_FIELDS) assert.ok(paths('background/').includes(`background.${field}`), field);
    for (const field of PERSONAS.OPTION_FIELDS) assert.ok(paths('persona/').includes(`personas.${field}`), field);
});

test('membersOf: tags metadata moves a setting between places', () => {
    const moved = 'chat/impersonation_prompt';
    assert.ok(membersOf(PLACES, names, shipped).ccUtility.includes(moved));
    const metaOf = (/** @type {string} */ name) => (name === moved ? { ...shipped(name), tags: ['response', 'sampling'] } : shipped(name));
    const members = membersOf(PLACES, names, metaOf);
    assert.ok(!members.ccUtility.includes(moved));
    assert.ok(members.ccSamplers.includes(moved));
});

test('touchedBy: places of settings a level states', () => {
    const members = membersOf(PLACES, names, shipped);
    const touching = touchedBy({
        'preset:warm': [{ set: { key: 'name', equals: 'chat/temperature' }, aspect: 'value', value: 1.2 }],
        'preset:look': [{ set: { key: 'name', equals: 'background/name' }, aspect: 'value', value: 'a.png' }],
        'preset:all': [{ set: { key: 'tags', contains: 'lorebook-budget' }, aspect: 'value', value: 1 }],
        user: [],
    }, members, shipped);
    assert.deepEqual(touching['preset:warm'], ['ccSamplers', 'aiResponse', 'page/response']);
    assert.deepEqual(touching['preset:look'], ['backgrounds', 'page/backgrounds']);
    assert.deepEqual(touching['preset:all'], ['worldInfo', 'page/lorebooks']);
    assert.deepEqual(touching.user, []);
});

test('touchedBy: includes places of switched-on presets', () => {
    const members = membersOf(PLACES, names, shipped);
    const touching = touchedBy({
        'preset:look': [{ set: { key: 'name', equals: 'background/name' }, aspect: 'value', value: 'a.png' }],
        'preset:both': [{ set: true, aspect: 'on:preset:look', value: true }, { set: true, aspect: 'on:preset:gone', value: true }],
        'preset:loop': [{ set: true, aspect: 'on:preset:loop', value: true }],
    }, members, shipped);
    assert.deepEqual(touching['preset:both'], ['backgrounds', 'page/backgrounds']);
    assert.deepEqual(touching['preset:loop'], []);
});
