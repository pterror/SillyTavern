import { describe, test, expect } from 'bun:test';

const ELSEWHERE = {
    'oai_settings.logit_bias': 'the logit bias editor',
    'textgenerationwebui_settings.sampler_order': 'the sampler order list',
    'textgenerationwebui_settings.sampler_priority': 'the sampler order list',
    'textgenerationwebui_settings.samplers': 'the sampler order list',
    'textgenerationwebui_settings.samplers_priorities': 'the sampler order list',
    'textgenerationwebui_settings.logit_bias': 'the logit bias editor',
    'textgenerationwebui_settings.custom_model': 'the connection panel',
    'textgenerationwebui_settings.bypass_status_check': 'the connection panel',
    'textgenerationwebui_settings.openrouter_allow_fallbacks': 'the connection panel',
    'textgenerationwebui_settings.generic_model': 'the connection panel',
};

describe('settings FIELDS', () => {
    test('cover every settingsToUpdate and setting_names key not in ELSEWHERE', async () => {
        const { FIELDS } = await import('../packages/features/settings/protocol.ts');
        const { settingsToUpdate } = await import('../public/scripts/chat-completion-defaults.js');
        const { setting_names } = await import('../public/scripts/textgen-setting-names.js');
        const declared = new Set(FIELDS.map(field => field.path));
        const listed = [
            ...Object.values(settingsToUpdate).filter(([selector, , , connection]) => selector && selector !== '#NULL_SELECTOR' && !connection).map(([, key]) => `oai_settings.${key}`),
            ...setting_names.map(name => `textgenerationwebui_settings.${name}`),
        ];
        const missing = listed.filter(p => !declared.has(p) && !(p in ELSEWHERE));
        expect(missing).toEqual([]);
    });
});
