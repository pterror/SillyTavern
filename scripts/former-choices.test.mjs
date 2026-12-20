import { test } from 'bun:test';
import assert from 'node:assert/strict';

import { singlesOf } from '../src/settings-cascade.js';
import { profilePresets } from '../src/settings-model/settings-compat.js';
import { withOriginalConnection } from './former-choices.mjs';

const NO_PRESETS = { named: () => undefined, has: () => false, values: () => ({}) };

test('withOriginalConnection: a profile entity whose connection ref is gone states the upstream profile connection', () => {
    const manager = { profiles: [
        { id: 'p1', mode: 'cc', name: 'Gemma', api: 'custom', model: 'gemma.gguf', 'api-url': 'http://127.0.0.1:8080/v1', 'secret-id': 's1' },
        { id: 'p2', mode: 'tc', name: 'Tabby', api: 'tabby', 'api-url': 'http://127.0.0.1:5000' },
    ] };
    // formerProfiles: `api` from a deleted connection entity is missing; its own fields are kept.
    const former = [
        { id: 'p1', mode: 'cc', name: 'Gemma', model: 'gemma.gguf', 'api-url': 'http://127.0.0.1:8080/v1', 'secret-id': 's1' },
        { id: 'p2', mode: 'tc', name: 'Tabby', 'api-url': 'http://127.0.0.1:9999' },
        { id: 'p3', mode: 'cc', name: 'Lone' },
    ];
    const profiles = former.map(profile => withOriginalConnection(profile, manager));
    const { drafts } = profilePresets({ profiles }, undefined, NO_PRESETS, hint => hint, [], new Map());
    const stated = drafts.map(draft => singlesOf({ statements: /** @type {any} */ (draft.values.statements) }));
    assert.deepEqual(stated[0], {
        'connection/type': 'openai_compatible', 'connection/mode': 'chat', 'connection/model': 'gemma.gguf',
        'connection/url': 'http://127.0.0.1:8080/v1', 'connection/secret': 's1',
    });
    assert.deepEqual(stated[1], { 'connection/type': 'tabby', 'connection/url': 'http://127.0.0.1:9999' }, 'the entity api-url wins over the original');
    assert.deepEqual(stated[2], {});
    assert.equal(profiles[2], former[2], 'no upstream profile: unchanged');
});
