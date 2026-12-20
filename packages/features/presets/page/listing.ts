import { used } from '../listing.ts';
import type { RecentKeys } from '../listing.ts';

export * from '../listing.ts';

const RECENT_KEY = 'presets/recent';

// Recent preset keys, per browser. `storage` null (e.g. storage disabled): nothing is remembered.
export function recentStore(storage: Storage | null): RecentKeys {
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
