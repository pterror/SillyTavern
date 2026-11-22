import assert from 'node:assert/strict';
import { test } from 'node:test';

import { loadEngine } from '../engine/load.js';
import { textMatches } from './text-matches.js';

/**
 * @param {(number[] | null)[]} found
 * @param {string[]} texts
 */
const parts = (found, texts) => found.map((spans, i) => spans && Array.from({ length: spans.length / 2 }, (_, k) => texts[i].slice(spans[2 * k], spans[2 * k + 1])));

for (const [kind, engine] of Object.entries({ native: loadEngine().binding, wasm: loadEngine({ platform: null }).binding })) {
    test(`matches every word with the last as a prefix, ignoring case and accents (${kind})`, () => {
        const texts = ['A red Lighthouse.', 'A lighthouse.', 'Rouge Phare', 'Café crème'];
        assert.deepEqual(parts(textMatches(engine, 'red LIGHTH', texts), texts), [['red', 'Lighthouse'], null, null, null]);
        assert.deepEqual(parts(textMatches(engine, 'cafe', texts), texts), [null, null, null, ['Café']]);
    });

    test(`matches a quoted phrase as whole words in order (${kind})`, () => {
        const texts = ['the big sister came', 'the big sisters came', 'sister big'];
        assert.deepEqual(parts(textMatches(engine, '"big sister"', texts), texts), [['big', 'sister'], null, null]);
    });

    test(`gives UTF-16 ranges past the basic plane (${kind})`, () => {
        const texts = ['🎉 party time'];
        const [spans] = textMatches(engine, 'party', texts);
        assert.deepEqual(spans, [3, 8]);
    });

    test(`matches everything with an empty search (${kind})`, () => {
        assert.deepEqual(textMatches(engine, '', ['a', 'b']), [[], []]);
    });
}
