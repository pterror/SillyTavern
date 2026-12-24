import assert from 'node:assert/strict';
import { test } from 'bun:test';

import { wellFormed } from './well-formed.js';

test('replaces lone surrogates wherever they are, and copies nothing without need', () => {
    const fine = { a: ['pair 😀', 1, null], b: { c: true } };
    assert.equal(wellFormed(fine), fine);
    const broken = JSON.parse('{"ok":{"x":"😀"},"n\\ud800":["a\\udc00b",{"deep":"\\ud83d"}]}');
    const repaired = wellFormed(broken);
    assert.deepEqual(repaired, { ok: { x: '😀' }, 'n\ufffd': ['a\ufffdb', { deep: '\ufffd' }] });
    assert.equal(repaired.ok, broken.ok);
    assert.equal(wellFormed(undefined), undefined);
});
