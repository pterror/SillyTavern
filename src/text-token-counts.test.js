import assert from 'node:assert/strict';
import { afterAll, test } from 'bun:test';

const { emptyUser } = await import('../tests/converted-user.fixture.js');
const { writeAllSettings } = await import('./settings-store.js');
const { shownTextCounts } = await import('./text-token-counts.js');
const { textCountKey } = await import('../public/scripts/text-count-key.js');

const user = await emptyUser('st-text-token-counts-test-');
afterAll(() => user.close());

const me = (await user.store.lib.writeCard({ avatar: 'me.png', lists: ['personas'] }, JSON.stringify({ spec: 'chara_card_v2', spec_version: '2.0', data: { name: 'Me', description: 'A tall traveller.', extensions: {} } }))).id;

const settings = (/** @type {Record<string, any>} */ extra = {}) => ({
    main_api: 'textgenerationwebui', textgenerationwebui_settings: { type: 'ooba', server_urls: { ooba: '' } }, persona: String(me),
    power_user: {
        tokenizer: 'gpt2', theme: 'Dark',
        instruct: { input_sequence: '### Input:' },
    },
    oai_settings: { prompts: [{ identifier: 'system_prompt', name: 'Main', content: 'Write the next reply.' }] },
    ...extra,
});

test('counts shown texts by key with chosen connection; none without one', async () => {
    writeAllSettings(user.directories, settings());
    const counted = await shownTextCounts(user.directories, {});
    const texts = ['A tall traveller.', '### Input:', 'Write the next reply.'];
    for (const text of texts) {
        assert.ok(Number.isInteger(counted?.counts[textCountKey(text)]) && counted.counts[textCountKey(text)] > 0, text);
    }
    assert.equal(typeof counted?.tokenizer, 'object');
    writeAllSettings(user.directories, settings({ main_api: '' }));
    assert.equal(await shownTextCounts(user.directories, {}), null);
});
