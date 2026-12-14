import { test } from 'bun:test';
import assert from 'node:assert/strict';

import { TYPE } from '../library-codes.js';
import { biasListFromUpstream, biasListToUpstream } from './sampler-presets.js';

test('stores a chat completion bias list as a catalog entity', () => {
    const entries = [{ id: 'u1', text: 'Hello', value: 10 }, { id: 'u2', text: 'Bye', value: -50 }];
    const { list, warnings } = biasListFromUpstream('Default (none)', structuredClone(entries));
    assert.equal(list.type, TYPE.biasList);
    assert.equal(list.key, 'Default (none)');
    assert.deepEqual(list.lists[0].map(part => part.key), ['Default (none):u1', 'Default (none):u2']);
    assert.deepEqual(warnings, []);
    assert.deepEqual(biasListToUpstream(JSON.parse(JSON.stringify(list))), entries);
    assert.deepEqual(biasListToUpstream(biasListFromUpstream('Empty', []).list), []);
});
