import assert from 'node:assert/strict';
import path from 'node:path';
import { test } from 'bun:test';

import { getConfigFilePath, getConfigValue, setConfigFilePath } from './util.js';
import { serverDirectory } from './server-directory.js';

const runRoot = /** @type {string} */ (process.env.ST_TEST_RUN_ROOT);

test('reads the run config with its data root in the run', () => {
    assert.ok(runRoot, 'test setup opened a run root');
    assert.equal(getConfigFilePath(), path.join(runRoot, 'config.yaml'));
    assert.equal(getConfigValue('dataRoot'), path.join(runRoot, 'data'));
    assert.equal(globalThis.DATA_ROOT, path.join(runRoot, 'data'));
});

test('rejects the installation config and data root', () => {
    assert.throws(() => setConfigFilePath(path.join(serverDirectory, 'config.yaml')), /test run config must be under/);
    assert.throws(() => { globalThis.DATA_ROOT = path.join(serverDirectory, 'data'); }, /data root must be under its run root/);
    assert.equal(getConfigFilePath(), path.join(runRoot, 'config.yaml'));
    assert.equal(globalThis.DATA_ROOT, path.join(runRoot, 'data'));
});
