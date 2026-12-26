import { editor, pick, setting, text } from '../../packages/features/settings/setting.js';

// Read by regex.js (REGEX_*) and book-choices.js (WORLD_INFO_BOOKS).

export const REGEX_GLOBAL = setting('regex/global', {
    label: text`Global Scripts`,
    control: editor('regex-scripts'),
    tags: ['regex'],
});
export const REGEX_SCOPED = setting('regex/scoped', {
    label: text`Scoped Scripts`,
    control: editor('regex-scripts'),
    tags: ['regex'],
});
export const REGEX_PRESET = setting('regex/preset', {
    label: text`Preset Scripts`,
    control: editor('regex-scripts'),
    tags: ['regex'],
});
export const WORLD_INFO_BOOKS = setting('world_info/books', {
    label: text`Active lorebooks`,
    control: pick('lorebooks', { many: true }),
    tags: ['lorebooks'],
});
