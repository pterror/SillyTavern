import { expect, test } from 'vite-plus/test';
import { presetGroupOf, settingGroupOf } from './protocol.ts';
import type { GroupMeta } from './protocol.ts';

const META: Record<string, GroupMeta> = {
    'chat/temperature': { tags: ['response', 'sampling'], files: ['preset.openai'] },
    'text/temp': { tags: ['response', 'sampling'], files: ['preset.textgenerationwebui'] },
    'chat/logit_bias': { tags: ['response', 'request'], files: [] },
    'instruct/wrap': { tags: ['formatting', 'instruct'], files: ['template.instruct'] },
    'sysprompt/enabled': { tags: ['prompts', 'system-prompt'], files: ['template.sysprompt'] },
    'prompt/layout': { tags: ['prompts', 'prompt-list'], files: ['preset.openai'] },
    'chat/impersonation_prompt': { tags: ['prompts', 'utility-prompts'], files: ['preset.openai'] },
    'connection/model': { connection: 'model', tags: ['connection', 'service'], files: [] },
    'theme/main_text_color': { tags: ['appearance', 'colors'], files: ['theme'] },
    'world_info/depth': { tags: ['lorebooks', 'lorebook-scan'], files: [] },
};
const metaOf = (name: string) => META[name];

test('groups a setting by what its metadata says it is', () => {
    const groups = Object.keys(META).map((name) => [name, settingGroupOf(metaOf(name))]);
    expect(Object.fromEntries(groups)).toEqual({
        'chat/temperature': 'sampling',
        'text/temp': 'sampling',
        'chat/logit_bias': 'sampling',
        'instruct/wrap': 'template',
        'sysprompt/enabled': 'template',
        'prompt/layout': 'prompt',
        'chat/impersonation_prompt': 'prompt',
        'connection/model': 'connection',
        'theme/main_text_color': 'theme',
        'world_info/depth': 'other',
    });
    expect(settingGroupOf(undefined)).toBe('other');
});

test('groups a preset by its settings, mixed when they differ or there are none', () => {
    expect(presetGroupOf(['text/temp', 'chat/temperature'], metaOf)).toBe('sampling');
    expect(presetGroupOf(['instruct/wrap', 'sysprompt/enabled'], metaOf)).toBe('template');
    expect(presetGroupOf(['chat/temperature', 'prompt/layout'], metaOf)).toBe('mixed');
    expect(presetGroupOf([], metaOf)).toBe('mixed');
});
