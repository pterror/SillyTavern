import { test } from 'bun:test';
import assert from 'node:assert/strict';

import { CONNECTION_TYPES } from '../../public/scripts/connection-settings.js';
import { CONNECTION_TYPE } from '../../public/scripts/settings.js';

const options = () => /** @type {{ options: { value: string, group?: unknown }[] }} */ (CONNECTION_TYPE.schema.control).options;

test('the service choice lists every connection type once, each under a group, a group\'s options together', () => {
    const values = options().map((option) => option.value);
    assert.deepEqual([...values].sort(), Object.keys(CONNECTION_TYPES).sort());
    assert.equal(new Set(values).size, values.length);
    assert.ok(options().every((option) => option.group !== undefined));
    const runs = options().filter((option, at, all) => at === 0 || all[at - 1]?.group !== option.group);
    assert.equal(new Set(runs.map((option) => option.group)).size, runs.length);
});

test('a chat completion source is under chat completion and a text completion type under text completion', () => {
    const group = (/** @type {string} */ value) => options().find((option) => option.value === value)?.group;
    for (const [type, known] of Object.entries(CONNECTION_TYPES)) {
        if ('chat' in known) assert.equal(group(type), group('openai'), type);
        else if ('text' in known) assert.equal(group(type), group('ollama'), type);
        else assert.notEqual(group(type), group('openai'), type);
    }
    assert.notEqual(group('openai'), group('ollama'));
    assert.deepEqual(options().slice(0, 2).map((option) => option.value), ['openai', 'openai_compatible']);
});
