import { test } from 'bun:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { testTmpdir } from '../tests/util/temp-run-root.js';
import { forgetModelLists, modelListOf, rememberModelList } from './model-lists.js';

test('rememberModelList: writes of one list at once all land, the last one kept', async () => {
    const root = fs.mkdtempSync(path.join(testTmpdir(), 'model-lists-'));
    const directories = { root };
    const lists = [1, 2, 3, 4].map(n => [{ id: `m${n}` }]);
    const stored = await Promise.all(lists.map(list => rememberModelList(directories, 'llamacpp', list)));
    assert.deepEqual(stored, [true, true, true, true]);
    forgetModelLists(directories);
    assert.deepEqual(modelListOf(directories, 'llamacpp').map(record => record.id), ['m4']);
    assert.deepEqual(fs.readdirSync(path.join(root, 'model-lists')), ['llamacpp.json']);
});
