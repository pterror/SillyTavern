import assert from 'node:assert/strict';
import { afterAll, test } from 'bun:test';

const { emptyUser } = await import('../tests/converted-user.fixture.js');
const { writeAllSettings } = await import('./settings-store.js');
const { settingsTexts, shownTextCounts } = await import('./text-token-counts.js');
const { textCountKey } = await import('../public/scripts/text-count-key.js');

const user = await emptyUser('st-text-token-counts-test-');
afterAll(() => user.close());

const settings = (/** @type {Record<string, any>} */ extra = {}) => ({
    main_api: 'textgenerationwebui', textgenerationwebui_settings: { type: 'ooba', server_urls: { ooba: '' } }, persona: 'me.png',
    power_user: {
        tokenizer: 'gpt2', theme: 'Dark',
        persona_data: { 'me.png': { description: 'A tall traveller.' }, 'you.png': { description: 'Not chosen.' } },
        instruct: { input_sequence: '### Input:' },
    },
    oai_settings: { prompts: [{ identifier: 'system_prompt', name: 'Main', content: 'Write the next reply.' }] },
    ...extra,
});

test('takes the texts of the text boxes and the chosen persona\'s description, not the other settings', () => {
    assert.deepEqual(settingsTexts(settings(), settings().power_user.persona_data).sort(), ['### Input:', 'A tall traveller.', 'Write the next reply.'].sort());
});

test('counts each shown text by its key, with the chosen connection, and nothing without one', async () => {
    writeAllSettings(user.directories, settings());
    const counted = await shownTextCounts(user.directories, {});
    for (const text of ['A tall traveller.', '### Input:', 'Write the next reply.']) {
        assert.ok(Number.isInteger(counted?.counts[textCountKey(text)]) && counted.counts[textCountKey(text)] > 0, text);
    }
    assert.equal(typeof counted?.tokenizer, 'object');
    writeAllSettings(user.directories, settings({ main_api: '' }));
    assert.equal(await shownTextCounts(user.directories, {}), null);
});
