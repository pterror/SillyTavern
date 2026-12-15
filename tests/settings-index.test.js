import { describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';

import { INDEX, declarationModules, settingsIndex } from '../scripts/settings-index.mjs';
import { membersOf } from '../src/settings-model/interface-places.js';
import * as index from '../packages/areas/settings/settings-index.js';
import * as data from '../packages/areas/settings/settings-data.js';

const root = path.resolve(import.meta.dir, '..');

test('settings-index.js is as the declaration modules make it', () => {
    const { text, problems } = settingsIndex(root);
    expect(problems).toEqual([]);
    expect(fs.readFileSync(path.join(root, INDEX), 'utf8')).toBe(text);
});

describe('the declarations make the schema settings-data.js lists', () => {
    test('the same settings, groups and places, each with the same metadata', () => {
        expect(Object.keys(index.SETTINGS).sort()).toEqual(Object.keys(data.SETTINGS).sort());
        for (const name of Object.keys(data.SETTINGS)) expect(index.SETTINGS[name]).toEqual(data.SETTINGS[name]);
        expect(Object.entries(index.GROUPS)).toEqual(Object.entries(data.GROUPS));
        expect(Object.entries(index.PLACES)).toEqual(Object.entries(data.PLACES));
    });

    test('each place shows the same settings in the same order', () => {
        const shipped = (/** @type {any} */ schema) => (/** @type {string} */ name) => ({ ...schema[name], name });
        expect(membersOf(index.PLACES, Object.keys(index.SETTINGS), shipped(index.SETTINGS)))
            .toEqual(membersOf(data.PLACES, Object.keys(data.SETTINGS), shipped(data.SETTINGS)));
    });

    test('only modules move against each other: each module\'s settings keep their order', async () => {
        const order = Object.keys(data.SETTINGS);
        for (const { file } of declarationModules(root).modules) {
            const declared = Object.values(await import(path.join(root, file))).flat().filter(value => value.kind === 'setting');
            const own = Object.keys(index.SETTINGS).filter(name => declared.some(value => value.name === name));
            expect(own).toEqual(order.filter(name => own.includes(name)));
        }
    });
});
