import { test } from 'bun:test';
import assert from 'node:assert/strict';
import { isDeepStrictEqual as isDeepEqual } from 'node:util';

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';

import { bundledFile, bundledId, bundledOfId, bundledPresets, bundledStatements, isBundledCopy, withBundledPresets } from './bundled-presets.js';
import { singlesOf } from './settings-cascade.js';
import { presetOf, presetsFromFiles } from './settings-model/presets.js';
import { contentHash } from './content-hash.js';
const history = JSON.parse(fs.readFileSync(new URL('./bundled-preset-history.json', import.meta.url), 'utf8'));

test('bundledPresets: every bundled preset and theme file, by section', () => {
    const all = bundledPresets();
    assert.equal(all.length, 133);
    assert.ok(all.some(p => p.section === 'theme' && p.name === 'Dark Lite'));
    assert.ok(all.some(p => p.section === 'template.instruct' && p.name === 'Llama 3 Instruct'));
    assert.equal(bundledOfId(bundledId('preset.openai', 'Default'))?.file, bundledFile('preset.openai', 'Default'));
    assert.equal(bundledOfId('preset.openai'), undefined);
});

test('isBundledCopy: equal regardless of key order; any changed value or other name is not', () => {
    const file = /** @type {Record<string, any>} */ (bundledFile('template.instruct', 'ChatML'));
    const reordered = Object.fromEntries(Object.entries(file).reverse());
    assert.ok(isBundledCopy('template.instruct', 'ChatML', reordered));
    assert.ok(!isBundledCopy('template.instruct', 'ChatML', { ...file, wrap: !file.wrap }));
    assert.ok(!isBundledCopy('template.instruct', 'Mine', file));
    assert.ok(!isBundledCopy('template.context', 'ChatML', file));
});

test('isBundledCopy: an older version of a bundled file, or of one since deleted, counts', () => {
    // public/instruct/Alpaca.json as of 1.11.0, before the files moved to default/content.
    const old = JSON.parse(execFileSync('git', ['show', '1.11.0:public/instruct/Alpaca.json'], { cwd: import.meta.dirname }).toString());
    assert.ok(!isDeepEqual(old, bundledFile('template.instruct', 'Alpaca')), 'changed since');
    assert.ok(isBundledCopy('template.instruct', 'Alpaca', old));
    assert.ok(!isBundledCopy('template.instruct', 'Alpaca', { ...old, wrap: !old.wrap }));
    for (const preset of bundledPresets()) assert.ok(history[bundledId(preset.section, preset.name)]?.includes(contentHash(preset.file)), `${bundledId(preset.section, preset.name)}: run scripts/bundled-preset-history.mjs`);
});

test('bundledStatements: the file converted as the importer converts it; a fresh copy each call', () => {
    const statements = /** @type {import('./settings-cascade.js').Statement[]} */ (bundledStatements('template.instruct', 'ChatML'));
    assert.equal(singlesOf({ statements })['instruct/input_sequence'], '<|im_start|>user');
    statements.length = 0;
    assert.ok(/** @type {any[]} */ (bundledStatements('template.instruct', 'ChatML')).length > 0);
    assert.equal(bundledStatements('template.instruct', 'Missing'), undefined);
});

test('bundledStatements: states every setting of the section, a defaultFrom one as the value it stands in for', () => {
    const values = singlesOf({ statements: /** @type {any} */ (bundledStatements('template.instruct', 'ChatML')) });
    assert.equal(values['instruct/first_input_sequence'], values['instruct/input_sequence']);
    assert.ok(Object.hasOwn(values, 'instruct/name_reply'));
});

test('withBundledPresets: a lookup of a bundled entry no preset has makes one; same-named templates share it', () => {
    let n = 0;
    const files = presetsFromFiles(section => (section === 'template.instruct' ? [{ name: 'Mine', file: { input_sequence: 'U:' } }] : section === 'preset.textgenerationwebui' ? [{ name: 'ChatML', file: { temp: 2 } }] : []), () => `k${++n}`);
    const { presets, drafts } = withBundledPresets(files.presets, () => `k${++n}`);
    const instruct = presets.named('template.instruct', 'ChatML');
    assert.equal(presets.named('template.context', 'ChatML'), instruct, 'one preset for the instruct and context templates');
    assert.equal(presets.named('template.instruct', 'ChatML'), instruct, 'made once');
    assert.equal(presets.named('template.instruct', 'Mine'), files.presets.named('template.instruct', 'Mine'), 'stored ones first');
    assert.equal(presets.named('template.instruct', 'Missing'), undefined);
    assert.deepEqual(drafts.map(d => presetOf(d).name), ['ChatML (Instruct)'], 'a taken name gets the kind\'s label');
    const values = singlesOf({ statements: /** @type {any} */ (presets.statements(/** @type {string} */ (instruct))) });
    assert.equal(values['instruct/input_sequence'], '<|im_start|>user');
    assert.ok(Object.keys(values).some(name => name.startsWith('context/')));
    assert.ok(presets.keys().includes(/** @type {string} */ (instruct)));
});
