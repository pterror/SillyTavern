import { expect, test } from 'vite-plus/test';
import { presetGroupOf, settingGroupOf } from './protocol.ts';
import type { GroupMeta } from './protocol.ts';

// Shapes of settings-index.js entries.
const META: Record<string, GroupMeta> = {
    'chat/temperature': { page: ['oai_settings.temp_openai'], sections: ['preset.openai'], family: 'cc' },
    'text/temp': { page: ['textgenerationwebui_settings.temp'], sections: ['preset.textgenerationwebui'] },
    'chat/logit_bias': { page: ['oai_settings.logit_bias'], family: 'cc' },
    'instruct/wrap': { page: ['power_user.instruct.wrap'], sections: ['template.instruct'] },
    'sysprompt/enabled': { page: ['power_user.sysprompt.enabled'] },
    'chat/prompts': { page: ['oai_settings.prompts'], sections: ['preset.openai'], family: 'cc' },
    'chat/impersonation_prompt': { sections: ['preset.openai'], family: 'cc', category: 'prompt' },
    'connection/model': { page: ['oai_settings.openai_model'], connection: 'model' },
    'theme/main_text_color': { page: ['power_user.main_text_color'], sections: ['theme'] },
    'world_info/depth': { page: ['world_info_settings.world_info_depth'], category: 'activation' },
};
const metaOf = (name: string) => META[name];

test('groups a setting by what its metadata says it is', () => {
    const groups = Object.keys(META).map((name) => [name, settingGroupOf(name, metaOf(name))]);
    expect(Object.fromEntries(groups)).toEqual({
        'chat/temperature': 'sampling',
        'text/temp': 'sampling',
        'chat/logit_bias': 'sampling',
        'instruct/wrap': 'template',
        'sysprompt/enabled': 'template',
        'chat/prompts': 'prompt',
        'chat/impersonation_prompt': 'prompt',
        'connection/model': 'connection',
        'theme/main_text_color': 'theme',
        'world_info/depth': 'other',
    });
    expect(settingGroupOf('gone', undefined)).toBe('other');
});

test('groups a preset by its settings, mixed when they differ or there are none', () => {
    expect(presetGroupOf(['text/temp', 'chat/temperature'], metaOf)).toBe('sampling');
    expect(presetGroupOf(['instruct/wrap', 'sysprompt/enabled'], metaOf)).toBe('template');
    expect(presetGroupOf(['chat/temperature', 'chat/prompts'], metaOf)).toBe('mixed');
    expect(presetGroupOf([], metaOf)).toBe('mixed');
});
