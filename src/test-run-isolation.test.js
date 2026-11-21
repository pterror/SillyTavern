import assert from 'node:assert/strict';
import path from 'node:path';
import { test } from 'node:test';

import { getConfigFilePath, getConfigValue, setConfigFilePath } from './util.js';
import { serverDirectory } from './server-directory.js';

const runRoot = /** @type {string} */ (process.env.ST_TEST_RUN_ROOT);

test('a test run reads its own config, whose data root is in the run', () => {
    assert.ok(runRoot, 'the shared test setup opened a run root');
    assert.equal(getConfigFilePath(), path.join(runRoot, 'config.yaml'));
    assert.equal(getConfigValue('dataRoot'), path.join(runRoot, 'data'));
    assert.equal(globalThis.DATA_ROOT, path.join(runRoot, 'data'));
});

test('a test run refuses the installation\'s config and data root', () => {
    assert.throws(() => setConfigFilePath(path.join(serverDirectory, 'config.yaml')), /must be under its run root/);
    assert.throws(() => { globalThis.DATA_ROOT = path.join(serverDirectory, 'data'); }, /must be under its run root/);
    assert.equal(getConfigFilePath(), path.join(runRoot, 'config.yaml'));
    assert.equal(globalThis.DATA_ROOT, path.join(runRoot, 'data'));
});
