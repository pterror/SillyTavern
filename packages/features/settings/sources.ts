import { levelName, levelText, switchingLevelOf } from '@st/protocol/levels';
import { text } from '@st/protocol/text';
import type { Data, Text } from '@st/protocol/text';
import { isPresetLevel } from './protocol.ts';
import type { Level, LevelRange, PresentLevel, PresetLevel } from './protocol.ts';

// A slider stop: a level that isn't a preset. `segment`: the levels it stands for, broadest first: the presets placed
// between the previous stop and it, then its own level.
export type Stop = { present: PresentLevel; segment: Level[] };

// Presets after the last stop join the last stop.
export function stopsOf(levels: readonly PresentLevel[]): Stop[] {
    const stops: Stop[] = [];
    let pending: Level[] = [];
    for (const present of levels) {
        if (isPresetLevel(present.level)) {
            pending.push(present.level);
            continue;
        }
        stops.push({ present, segment: [...pending, present.level] });
        pending = [];
    }
    const last = stops.at(-1);
    if (last) last.segment.push(...pending);
    return stops;
}

// -1 if no stop stands for `level`.
export const stopIndexOf = (stops: readonly Stop[], level: Level): number =>
    stops.findIndex((stop) => stop.segment.includes(level));

// The range a pair of stops selects: `from` reaches the broadest level of its stop's segment, so the presets placed
// just broader than a stop are read with it.
export function rangeOfStops(stops: readonly Stop[], from: number, to: number): LevelRange | null {
    const [low, high] = from <= to ? [from, to] : [to, from];
    const broad = stops[low];
    const narrow = stops[high];
    if (!broad || !narrow) return null;
    return { from: broad.segment[0] ?? broad.present.level, to: narrow.present.level };
}

// `range` with a preset `to` moved to the stop standing for it, so writes never land in a preset.
export function rangeOnStops(range: LevelRange, levels: readonly PresentLevel[]): LevelRange {
    if (!isPresetLevel(range.to)) return range;
    const stops = stopsOf(levels);
    const stop = stops[stopIndexOf(stops, range.to)];
    return stop ? { ...range, to: stop.present.level } : range;
}

// Where a value comes from, as the slider shows it: `level`, a stop's level; `preset`, the preset the value comes
// from, switched on at `level`. A preset with no recorded switch keeps its own level.
export type Shown = { level: Level; preset: PresetLevel | null };

// `switches`: per preset, the level that switches it on, which may itself be a preset.
export function shownSourceOf(source: Level, switches: Partial<Record<PresetLevel, Level>>): Shown {
    if (!isPresetLevel(source)) return { level: source, preset: null };
    const level = switchingLevelOf(source, switches) as Level | null;
    return { level: level ?? source, preset: source };
}

// E.g. "User · from Gemma 4", "Model · Gemma 4". `names`: level names (a preset's, the model's template).
export function sourceLabel(
    shown: Shown,
    names: (level: Level) => string | null,
    t: (text: string) => string = (text) => text,
): string {
    const own = names(shown.level);
    const level =
        own === null
            ? t(levelName(shown.level))
            : shown.level === 'model'
              ? `${t(levelName(shown.level))} · ${own}`
              : `${t(levelName(shown.level))} (${own})`;
    if (shown.preset === null || shown.preset === shown.level) return level;
    return `${level} · ${t('from')} ${names(shown.preset) ?? t(levelName(shown.preset))}`;
}

// Every level of LEVELS, and every preset, has a name.
const nameOfLevel = (level: Level): Text => levelText(level) ?? text`Preset`;

// A level as the slider names it: "User", "This device (Firefox)", "Model · Gemma 4". `name`: the level's own.
export function levelLabel(level: Level, name: Data | null): Text {
    if (name === null) return nameOfLevel(level);
    if (isPresetLevel(level)) return text`${name}`;
    return level === 'model' ? text`${nameOfLevel(level)} · ${name}` : text`${nameOfLevel(level)} (${name})`;
}

// sourceLabel as a Text: "User · from Gemma 4".
export function sourceText(shown: Shown, names: (level: Level) => Data | null): Text {
    const level = levelLabel(shown.level, names(shown.level));
    if (shown.preset === null || shown.preset === shown.level) return level;
    return text`${level} · from ${levelLabel(shown.preset, names(shown.preset))}`;
}

// Values per stop, a preset's counted at the stop of the level switching it on.
export function stopCounts(
    counts: Partial<Record<Level, number>>,
    switches: Partial<Record<PresetLevel, Level>>,
): Partial<Record<Level, number>> {
    const out: Partial<Record<Level, number>> = {};
    for (const [level, count] of Object.entries(counts) as [Level, number][]) {
        const { level: at } = shownSourceOf(level, switches);
        out[at] = (out[at] ?? 0) + count;
    }
    return out;
}
