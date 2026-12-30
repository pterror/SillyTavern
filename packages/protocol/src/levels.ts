import { text, textString } from './text.js';
import type { Text } from './text.js';

// Display names of settings levels, as on the level slider. Use these wherever the app names a value's source.
export const LEVEL_NAMES: Readonly<Record<string, Text>> = {
    default: text`Default`,
    model: text`Model`,
    preset: text`Preset`,
    user: text`User`,
    device: text`This device`,
    world: text`World`,
    group: text`Group`,
    character: text`Character`,
    bookmarks: text`Bookmarks`,
    here: text`History`,
    tab: text`This tab`,
};

// Preset levels are `preset:<key>`. An unknown level is named by its id.
export const levelText = (level: string): Text | undefined =>
    LEVEL_NAMES[level.startsWith('preset:') ? 'preset' : level];

/** The English name, for server messages. */
export const levelName = (level: string): string => {
    const name = levelText(level);
    return name === undefined ? level : textString(name);
};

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

// The level presets are applied at while changes go to `level`: a preset's is the one applying it, so choosing another
// there replaces it.
export const applyingLevelOf = (level: string, switches: Readonly<Record<string, string | undefined>>): string =>
    level.startsWith('preset:') ? (switchingLevelOf(level, switches) ?? 'user') : level;
