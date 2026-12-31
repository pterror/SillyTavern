// How presets are listed and searched; no DOM, so pages on the kit's JSX use it too.
import { searchClauses } from '@st/protocol/search';
import { PRESET_GROUPS } from './protocol.ts';
import type { AnyPreset, PresetGroup } from './protocol.ts';

export const RECENT_SHOWN = 5;
// Kept beyond RECENT_SHOWN so deleting a recent preset lets an older one back in.
const RECENT_KEPT = 20;

// Every word or quoted phrase of `query` (the app's search syntax) is in the name, ignoring case.
export function matches(name: string, query: string): boolean {
    const lower = name.toLocaleLowerCase();
    return searchClauses(query).every((clause) => lower.includes(clause.text.toLocaleLowerCase()));
}

// Non-empty groups in PRESET_GROUPS order, each in the order given.
export function grouped(presets: readonly AnyPreset[], query: string): { group: PresetGroup; presets: AnyPreset[] }[] {
    const shown = presets.filter((preset) => matches(preset.name, query));
    return PRESET_GROUPS.flatMap((group) => {
        const members = shown.filter((preset) => preset.group === group);
        return members.length === 0 ? [] : [{ group, presets: members }];
    });
}

// `keys`: most recent first. Keys of presets that are gone are skipped.
export function recentOf(keys: readonly string[], presets: readonly AnyPreset[]): AnyPreset[] {
    return keys.flatMap((key) => presets.find((preset) => preset.key === key) ?? []).slice(0, RECENT_SHOWN);
}

// A preset stating it is a connection, whatever else it states.
const CONNECTION = 'connection/type';

// Presets offered on the page `place` of `places` (the settings each page holds): those stating some setting and only
// settings of that page, and every connection on the page holding CONNECTION. Settings on no page aren't counted;
// switches (`on:` statements) aren't settings.
export function offeredOn(
    presets: readonly AnyPreset[],
    places: Readonly<Record<string, readonly string[]>>,
    place: string,
): AnyPreset[] {
    const onPage = new Set(places[place]);
    const onAny = new Set(Object.values(places).flat());
    return presets.filter((preset) => {
        const names = Object.keys(preset.settings).filter((name) => onAny.has(name));
        if (onPage.has(CONNECTION) && names.includes(CONNECTION)) return true;
        return names.length > 0 && names.every((name) => onPage.has(name));
    });
}

// `presets` with the ones in `keys` (most recent first) moved to the front, in `keys` order.
export function recentFirst(keys: readonly string[], presets: readonly AnyPreset[]): AnyPreset[] {
    const rank = (preset: AnyPreset) => {
        const at = keys.indexOf(preset.key);
        return at === -1 ? keys.length : at;
    };
    return [...presets].sort((a, b) => rank(a) - rank(b));
}

export function used(keys: readonly string[], key: string): string[] {
    return [key, ...keys.filter((other) => other !== key)].slice(0, RECENT_KEPT);
}

/** Recent preset keys, most recent first: `use` records a pick and answers the new order. */
export type RecentKeys = { read(): string[]; use(key: string): string[] };
