// How the kit pages group presets: the Presets page's list and a settings page's preset picker.
import { text } from '@st/protocol/text';
import type { Text } from '@st/protocol/text';
import { grouped, recentOf } from '../listing.ts';
import type { AnyPreset, PresetGroup } from '../protocol.ts';

export const GROUPS: Record<PresetGroup, Text> = {
    sampling: text`Sampling`,
    template: text`Template`,
    prompt: text`Prompt`,
    connection: text`Connection`,
    theme: text`Theme`,
    other: text`Other`,
    mixed: text`Mixed`,
};

/**
 * `presets` matching `query`, each listed once under its heading: the recent ones (`recent`, most recent first) under
 * "Recently used" while nothing is searched, then each group in order.
 */
export function listedByGroup(
    recent: readonly string[],
    presets: readonly AnyPreset[],
    query: string,
): { preset: AnyPreset; group: Text }[] {
    const recentShown = query === '' ? recentOf(recent, presets) : [];
    const inRecent = new Set(recentShown.map((preset) => preset.key));
    return [
        ...recentShown.map((preset) => ({ preset, group: text`Recently used` })),
        ...grouped(presets, query).flatMap((entry) =>
            entry.presets
                .filter((preset) => !inRecent.has(preset.key))
                .map((preset) => ({ preset, group: GROUPS[entry.group] })),
        ),
    ];
}
