import { test } from 'bun:test';
import assert from 'node:assert/strict';

import {
    apiOfConnectionType, connectionTypeOfApi, serverHistoryFromUpstream, serverHistoryToUpstream,
} from './connection-catalogs.js';

const json = value => JSON.parse(JSON.stringify(value));

test('selects connection types by upstream /api names', () => {
    assert.equal(connectionTypeOfApi('claude'), 'openai:claude');
    assert.equal(connectionTypeOfApi('google'), 'openai:makersuite');
    assert.equal(connectionTypeOfApi('openrouter'), 'openai:openrouter');
    assert.equal(connectionTypeOfApi('openrouter-text'), 'textgenerationwebui:openrouter');
    assert.equal(connectionTypeOfApi('kcpp'), 'textgenerationwebui:koboldcpp');
    assert.equal(connectionTypeOfApi('horde'), 'horde');
    assert.equal(connectionTypeOfApi('nope'), undefined);
    assert.equal(apiOfConnectionType('textgenerationwebui:koboldcpp'), 'koboldcpp');
    assert.equal(apiOfConnectionType('openai:openai'), 'openai');
    assert.equal(apiOfConnectionType('openai:makersuite'), 'google');
});


test('keys server history by label and URL', () => {
    const servers = [
        { label: 'kobold', url: 'http://127.0.0.1:5001', lastConnection: 1 },
        { label: 'textgenerationwebui_llamacpp', url: 'http://127.0.0.1:8080', lastConnection: 2 },
        { label: 'kobold', url: 'http://127.0.0.1:5001', lastConnection: 3 },
        { label: 'kobold', url: 'not a url', lastConnection: 4 },
    ];
    const { servers: drafts, warnings } = serverHistoryFromUpstream(structuredClone(servers));
    assert.equal(drafts[0].key, 'kobold http://127.0.0.1:5001');
    assert.deepEqual(drafts[0].values, { lastConnection: 1 });
    assert.equal(drafts[2].key, 'kobold http://127.0.0.1:5001 #2');
    assert.equal(warnings.length, 1);
    assert.deepEqual(serverHistoryToUpstream(json(drafts)), servers);
});
