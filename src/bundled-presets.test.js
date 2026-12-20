import { test } from 'bun:test';
import assert from 'node:assert/strict';

import { bundledFile, bundledId, bundledOfId, bundledPresets, bundledStatements, isBundledCopy } from './bundled-presets.js';
import { singlesOf } from './settings-cascade.js';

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

test('bundledStatements: the file converted as the importer converts it; a fresh copy each call', () => {
    const statements = /** @type {import('./settings-cascade.js').Statement[]} */ (bundledStatements('template.instruct', 'ChatML'));
    assert.equal(singlesOf({ statements })['instruct/input_sequence'], '<|im_start|>user');
    statements.length = 0;
    assert.ok(/** @type {any[]} */ (bundledStatements('template.instruct', 'ChatML')).length > 0);
    assert.equal(bundledStatements('template.instruct', 'Missing'), undefined);
});
