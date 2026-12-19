import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'bun:test';

import { testTmpdir } from '../../tests/util/temp-run-root.js';
import { connectionSecret, getAllSecrets, readSecret, SecretManager, SECRET_KEYS, writeSecret } from './secrets.js';

const root = fs.mkdtempSync(path.join(testTmpdir(), 'st-secrets-test-'));
const directories = /** @type {any} */ ({ root });
const first = writeSecret(directories, SECRET_KEYS.OPENAI, 'sk-first');
const second = writeSecret(directories, SECRET_KEYS.OPENAI, 'sk-second');
const proxy = writeSecret(directories, SECRET_KEYS.PROXY, 'proxy-pw', 'P');

test('connectionSecret: returns the secret by id, regardless of key', () => {
    assert.equal(connectionSecret(directories, first), 'sk-first');
    assert.equal(connectionSecret(directories, second), 'sk-second');
    assert.equal(connectionSecret(directories, proxy), 'proxy-pw', 'proxy password by id');
});

test('connectionSecret: missing or unknown id returns empty', () => {
    assert.equal(connectionSecret(directories, null), '');
    assert.equal(connectionSecret(directories, ''), '');
    assert.equal(connectionSecret(directories, 'no-such-id'), '');
});

test('readSecret: without id returns the newest value for the key', () => {
    assert.equal(readSecret(directories, SECRET_KEYS.OPENAI), 'sk-second');
    assert.equal(readSecret(directories, SECRET_KEYS.OPENAI, first), 'sk-first');
    assert.equal(getAllSecrets(directories)[SECRET_KEYS.OPENAI], 'sk-second');
});

test('SecretManager: no active flag; delete keeps other secrets', () => {
    const manager = new SecretManager(directories);
    const state = manager.getSecretState()[SECRET_KEYS.OPENAI];
    assert.deepEqual(state?.map(secret => Object.keys(secret).sort()), [['id', 'label', 'value'], ['id', 'label', 'value']]);
    manager.deleteSecret(SECRET_KEYS.OPENAI, second);
    assert.equal(connectionSecret(directories, first), 'sk-first');
    assert.equal(readSecret(directories, SECRET_KEYS.OPENAI), 'sk-first');
});
