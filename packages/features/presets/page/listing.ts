import { searchClauses } from '@st/protocol/search';
import { PRESET_GROUPS } from '../protocol.ts';
import type { AnyPreset, PresetGroup } from '../protocol.ts';

export const RECENT_SHOWN = 5;
// Kept beyond RECENT_SHOWN so deleting a recent preset lets an older one back in.
const RECENT_KEPT = 20;
const RECENT_KEY = 'presets/recent';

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

// Presets offered on a page holding settings `members`: those stating some setting and only settings in `members`.
// Switches (`on:` statements) aren't settings, so a profile is judged by the settings it states.
export function offeredOn(presets: readonly AnyPreset[], members: readonly string[]): AnyPreset[] {
    const onPage = new Set(members);
    return presets.filter((preset) => {
        const names = Object.keys(preset.settings);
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

// Recent preset keys, per browser. `storage` null (e.g. storage disabled): nothing is remembered.
export function recentStore(storage: Storage | null) {
    const read = (): string[] => {
        try {
            const parsed: unknown = JSON.parse(storage?.getItem(RECENT_KEY) ?? '[]');
            return Array.isArray(parsed) ? parsed.filter((key): key is string => typeof key === 'string') : [];
        } catch {
            return [];
        }
    };
    return {
        read,
        use(key: string): string[] {
            const next = used(read(), key);
            storage?.setItem(RECENT_KEY, JSON.stringify(next));
            return next;
        },
    };
}

export function localStorageOrNull(): Storage | null {
    try {
        return window.localStorage;
    } catch {
        return null;
    }
}
