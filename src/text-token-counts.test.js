import assert from 'node:assert/strict';
import { after, test } from 'node:test';


const { emptyUser } = await import('../tests/converted-user.fixture.js');
const { writeAllSettings } = await import('./settings-store.js');
const { textTokenCounts } = await import('./text-token-counts.js');

const user = await emptyUser('st-text-token-counts-test-');
after(() => user.close());

/**
 * @param {Record<string, any>} [extra]
 */
function settings(extra = {}) {
    return {
        main_api: 'openai', user_avatar: 'me.png', active_character: 'rex.png',
        oai_settings: { chat_completion_source: 'custom', custom_model: 'unknown-model', custom_url: '' },
        power_user: { persona_data: { 'me.png': { description: 'A tall traveller from the north.' } } },
        extension_settings: { note: { default: 'Keep it short.', chara: [{ name: 'rex', prompt: 'Rex limps.', useChara: true }] } },
        ...extra,
    };
}

test('counts visible texts with the chosen connection', async () => {
    writeAllSettings(user.directories, settings());
    const counts = await textTokenCounts(user.directories, {}, { chatNote: 'It rains.' });
    assert.ok(counts);
    for (const key of ['persona', 'note_default', 'note_chara', 'chat_note']) {
        assert.ok(Number.isInteger(counts[key]) && counts[key] > 0, `${key}: ${counts[key]}`);
    }
    assert.equal(typeof counts.tokenizer?.key, 'string');
});

test('counts no note for a character without one', async () => {
    writeAllSettings(user.directories, settings({ active_character: 'ann.png' }));
    const counts = await textTokenCounts(user.directories, {});
    assert.equal(counts?.note_chara, null);
    assert.equal(counts && 'chat_note' in counts, false);
});

test('counts nothing without a chosen connection', async () => {
    writeAllSettings(user.directories, settings({ main_api: '' }));
    assert.equal(await textTokenCounts(user.directories, {}), null);
});
