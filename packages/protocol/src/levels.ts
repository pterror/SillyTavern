// Display names of settings levels, as on the level slider. Use these wherever the app names a value's source.
export const LEVEL_NAMES: Record<string, string> = {
    default: 'Default',
    preset: 'Preset',
    user: 'User',
    device: 'This device',
    world: 'World',
    group: 'Group',
    character: 'Character',
    bookmarks: 'Bookmarks',
    chat: 'Chat',
    tab: 'This tab',
};

// Preset levels are `preset:<key>`.
export const levelName = (level: string): string =>
    LEVEL_NAMES[level.startsWith('preset:') ? 'preset' : level] ?? level;
