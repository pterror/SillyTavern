import { levelText } from '@st/protocol/levels';
import { text } from '@st/protocol/text';
import type { Data, Text } from '@st/protocol/text';
import { useTab } from '@st/page/app';

export type PresetLevel = `preset:${string}`;

// The part of the settings view the presets pages read.
export type LevelsView = {
    levels: { level: string; name: Data | null }[];
    places: Record<string, string[]>;
    switches: Partial<Record<PresetLevel, string>>;
    range: { from: string; to: string };
};

/** A level's name as the tab's settings view words it: its kind, and its own name if it has one. */
export function useLevelName(): (level: string) => Text {
    const { client } = useTab();
    const settings = client.view<LevelsView>('settings');
    return (level) => {
        const name = settings()?.levels.find((present) => present.level === level)?.name ?? null;
        const own = levelText(level) ?? text`Level`;
        return name === null ? own : text`${own} (${name})`;
    };
}
