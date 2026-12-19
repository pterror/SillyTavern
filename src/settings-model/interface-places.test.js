import { test } from 'bun:test';
import assert from 'node:assert/strict';

import { PLACES, SETTINGS } from '../../packages/areas/settings/settings-index.js';
import { membersOf, touchedBy } from './interface-places.js';
import * as BACKGROUNDS from '@st/backgrounds/protocol';
import * as PERSONAS from '@st/personas/protocol';

const names = Object.keys(SETTINGS);
const shipped = (/** @type {string} */ name) => ({ ...SETTINGS[name], name });

test('the Backgrounds and Personas pages\' options are settings of the values those pages take', () => {
    const values = (/** @type {string} */ name) => SETTINGS[name].options?.map(option => option.value);
    assert.deepEqual(values('background/fitting'), [...BACKGROUNDS.FITTINGS]);
    assert.deepEqual(values('background/sort_order'), [...BACKGROUNDS.SORT_ORDERS]);
    assert.deepEqual([SETTINGS['background/tile_size'].min, SETTINGS['background/tile_size'].max], [BACKGROUNDS.TILE_SIZE.min, BACKGROUNDS.TILE_SIZE.max]);
    assert.deepEqual(values('persona/sort_order'), [...PERSONAS.SORT_ORDERS]);
    assert.deepEqual([SETTINGS['persona/tile_size'].min, SETTINGS['persona/tile_size'].max], [PERSONAS.TILE_SIZE.min, PERSONAS.TILE_SIZE.max]);
    const paths = (/** @type {string} */ prefix) => names.filter(name => name.startsWith(prefix)).map(name => SETTINGS[name].page?.[0]);
    for (const field of BACKGROUNDS.OPTION_FIELDS) assert.ok(paths('background/').includes(`background.${field}`), field);
    for (const field of PERSONAS.OPTION_FIELDS) assert.ok(paths('persona/').includes(`personas.${field}`), field);
});

test('a statement of metadata moves a setting between places', () => {
    const metaOf = (/** @type {string} */ name) => (name === 'chat/seed' ? { ...shipped(name), category: 'sampling' } : shipped(name));
    const members = membersOf(PLACES, names, metaOf);
    assert.ok(!members.ccUtility.includes('chat/seed'));
    assert.equal(members.ccSamplers.at(-1), 'chat/seed');
});

test('a level touches the places with a setting one of its statements is about', () => {
    const members = membersOf(PLACES, names, shipped);
    const touching = touchedBy({
        'preset:warm': [{ set: { key: 'name', equals: 'chat/temperature' }, aspect: 'value', value: 1.2 }],
        'preset:look': [{ set: { key: 'name', equals: 'background/name' }, aspect: 'value', value: 'a.png' }],
        'preset:all': [{ set: { key: 'family', equals: 'worldInfo' }, aspect: 'value', value: 1 }],
        user: [],
    }, members, shipped);
    assert.deepEqual(touching['preset:warm'], ['ccSamplers', 'aiResponse']);
    assert.deepEqual(touching['preset:look'], ['backgrounds']);
    assert.deepEqual(touching['preset:all'], ['worldInfo']);
    assert.deepEqual(touching.user, []);
});

test('a level switching another on touches the places that level touches', () => {
    const members = membersOf(PLACES, names, shipped);
    const touching = touchedBy({
        'preset:look': [{ set: { key: 'name', equals: 'background/name' }, aspect: 'value', value: 'a.png' }],
        'preset:both': [{ set: true, aspect: 'on:preset:look', value: true }, { set: true, aspect: 'on:preset:gone', value: true }],
        'preset:loop': [{ set: true, aspect: 'on:preset:loop', value: true }],
    }, members, shipped);
    assert.deepEqual(touching['preset:both'], ['backgrounds']);
    assert.deepEqual(touching['preset:loop'], []);
});
