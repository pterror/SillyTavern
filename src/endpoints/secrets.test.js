import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'bun:test';

import { testTmpdir } from '../../tests/util/temp-run-root.js';
import { connectionSecret, SECRET_KEYS, writeSecret } from './secrets.js';

const root = fs.mkdtempSync(path.join(testTmpdir(), 'st-secrets-test-'));
const directories = /** @type {any} */ ({ root });
const active = writeSecret(directories, SECRET_KEYS.OPENAI, 'sk-active');
const proxy = writeSecret(directories, SECRET_KEYS.PROXY, 'proxy-pw', 'P');

test('a connection to its service\'s own URL falls back to the key\'s active secret', () => {
    assert.equal(connectionSecret(directories, SECRET_KEYS.OPENAI, null), 'sk-active');
    assert.equal(connectionSecret(directories, SECRET_KEYS.OPENAI, proxy), 'sk-active', 'an id of another key');
    assert.equal(connectionSecret(directories, SECRET_KEYS.OPENAI, active), 'sk-active');
});

test('a reverse proxy gets only the proxy password the id names, never the source\'s key', () => {
    assert.equal(connectionSecret(directories, SECRET_KEYS.OPENAI, proxy, { proxy: 'http://p' }), 'proxy-pw');
    assert.equal(connectionSecret(directories, SECRET_KEYS.OPENAI, active, { proxy: 'http://p' }), '');
    assert.equal(connectionSecret(directories, SECRET_KEYS.OPENAI, null, { proxy: 'http://p' }), '');
});

test('a URL the user gives gets only the key the id names', () => {
    const custom = writeSecret(directories, SECRET_KEYS.CUSTOM, 'custom-key');
    assert.equal(connectionSecret(directories, SECRET_KEYS.CUSTOM, custom, { ownUrl: false }), 'custom-key');
    assert.equal(connectionSecret(directories, SECRET_KEYS.CUSTOM, null, { ownUrl: false }), '');
    assert.equal(connectionSecret(directories, SECRET_KEYS.CUSTOM, active, { ownUrl: false }), '');
});
