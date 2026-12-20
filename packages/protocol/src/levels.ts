// Display names of settings levels, as on the level slider. Use these wherever the app names a value's source.
export const LEVEL_NAMES: Record<string, string> = {
    default: 'Default',
    model: 'Model',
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

// The level, not a preset, that switches preset `level` on, following presets switched on by presets. `switches`: per
// preset, the level switching it on. Null if the chain ends or loops before such a level.
export function switchingLevelOf(level: string, switches: Readonly<Record<string, string | undefined>>): string | null {
    const seen = new Set([level]);
    let at = switches[level];
    while (at !== undefined && at.startsWith('preset:')) {
        if (seen.has(at)) return null;
        seen.add(at);
        at = switches[at];
    }
    return at ?? null;
}
