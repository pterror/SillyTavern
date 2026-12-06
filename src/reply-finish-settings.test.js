import assert from 'node:assert/strict';
import { afterAll, test } from 'bun:test';

const { writeAllSettings } = await import('./settings-store.js');
const { readReplyFinishSettings } = await import('./reply-reasoning.js');
const { continuedText } = await import('../public/scripts/continued-text.js');
const { convertedUser } = await import('../tests/converted-user.fixture.js');

const user = await convertedUser('st-reply-finish-settings-test-');
globalThis.DATA_ROOT = user.dataRoot;
afterAll(() => user.close());

/** @param {Record<string, unknown>} oai */
function chatCompletionSettings(oai) {
    writeAllSettings(user.directories, {
        main_api: 'openai',
        power_user: { context: {}, reasoning: { auto_parse: false, prefix: '<think>', suffix: '</think>' } },
        oai_settings: { chat_completion_source: 'deepseek', ...oai },
    });
    return readReplyFinishSettings(user.directories, { mainApi: 'openai', source: 'deepseek' });
}

test('keeps a reply\'s reasoning unless "show thoughts" is off', async () => {
    assert.equal((await chatCompletionSettings({})).showThoughts, true);
    assert.equal((await chatCompletionSettings({ show_thoughts: true })).showThoughts, true);
    assert.equal((await chatCompletionSettings({ show_thoughts: false })).showThoughts, false);
});

test('joins a chat completion continue with its postfix, a space by default', async () => {
    assert.equal((await chatCompletionSettings({})).continuePostfix, ' ');
    assert.equal((await chatCompletionSettings({ continue_postfix: '\n' })).continuePostfix, '\n');
    writeAllSettings(user.directories, { main_api: 'textgenerationwebui', textgenerationwebui_settings: { type: 'generic' } });
    assert.equal((await readReplyFinishSettings(user.directories, { mainApi: 'textgenerationwebui', source: 'generic' })).continuePostfix, '');
});

test('appends the postfix unless the continued text ends with a space', () => {
    assert.equal(continuedText('More.', '\n'), 'More.\n');
    assert.equal(continuedText('More. ', '\n'), 'More. ');
    assert.equal(continuedText('More.', ''), 'More.');
});
