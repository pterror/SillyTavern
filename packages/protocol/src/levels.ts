// The names the settings level slider gives its levels; wherever the app says where a value comes from, on a page or
// in a message, it names the level so.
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

// A preset's level is `preset:<key>`.
export const levelName = (level: string): string =>
    LEVEL_NAMES[level.startsWith('preset:') ? 'preset' : level] ?? level;
