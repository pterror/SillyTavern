import { text } from '@st/protocol/text';
import type { Data, Text } from '@st/protocol/text';
import { useTab } from '@st/page/app';
import { LIVE_VIEW, VIEW, samplerSelectOf } from '../protocol.ts';
import type { Level, LiveView, PickList, SettingsView } from '../protocol.ts';
import { SETTINGS } from '../settings-index.js';
import type { Link, Option, ShownSetting } from '../settings-index.js';
import { isVisible, offeredOptions } from '../shown.ts';
import { shownSourceOf, sourceText } from '../sources.ts';

// A refusal from the server, shown where the change was made.
export const refused = (error: Data): Text => text`Not saved: ${error}`;

/** Resolves when the server takes the action, and rejects with its refusal. */
export async function sent(result: Promise<{ ok: true } | { ok: false; error: string }>): Promise<void> {
    const answer = await result;
    // TODO(step 4): the page core's client types the server's refusal as a string; it is the server's text, so Data.
    if (!answer.ok) throw refused(answer.error as Data);
}

export const shownSetting = (name: string): ShownSetting | undefined => {
    const data = SETTINGS[name];
    return data?.label === undefined ? undefined : data;
};

/** A level's own statement of a setting: the level, and the value it states. */
export type StatedAt = { readonly level: Level; readonly value: unknown };

/**
 * Setting `name` as the tab's settings view shows it: its value, where it comes from, and how to change it. With `at`,
 * as level `at.level` states it instead (a preset): its value there, written there, and shown whatever the backend.
 */
export function useSetting(name: string, data: ShownSetting, at?: () => StatedAt | undefined) {
    const { client } = useTab();
    const view = client.view<SettingsView>(VIEW);
    const live = client.view<LiveView>(LIVE_VIEW);
    // Writes go to the top of the range, or to the level stating it.
    const writeLevel = (): Level => at?.()?.level ?? view()?.range.to ?? 'default';
    const send = (type: string, payload: Record<string, unknown>) =>
        sent(client.send(type, { setting: name, level: writeLevel(), ...payload }));
    return {
        value: (): unknown => {
            const stated = at?.();
            return stated === undefined ? view()?.values[name] : stated.value;
        },
        visible: (): boolean => {
            const current = view();
            if (current === undefined) return false;
            return at?.() !== undefined || isVisible(data, current.api, samplerSelectOf(current));
        },
        disabled: (): boolean => writeLevel() === 'default',
        /** What to call to put the setting back as it is now where changes go; null while it can't be changed. */
        restorer: (): (() => Promise<void>) | null => {
            const level = writeLevel();
            if (level === 'default') return null;
            const stated = at?.();
            const value = stated === undefined ? view()?.values[name] : stated.value;
            const own = stated !== undefined || level === 'user' || view()?.sources[name] === level;
            if (!own || value === undefined) return () => send('settings.unset', { level });
            // The view's value changes in place.
            const kept: unknown = JSON.parse(JSON.stringify(value));
            return () => send('settings.set', { level, value: kept });
        },
        // The stop the value comes from; `unset` when the range starts above the defaults and states nothing.
        level: (): Level | 'unset' | undefined => {
            if (at?.() !== undefined) return undefined;
            const current = view();
            const source = current?.sources[name];
            if (current === undefined) return undefined;
            if (source === undefined) return current.range.from === 'default' ? undefined : 'unset';
            return shownSourceOf(source, current.switches).level;
        },
        source: (): Text | undefined => {
            if (at?.() !== undefined) return undefined;
            const current = view();
            const source = current?.sources[name];
            if (current === undefined || source === undefined) return undefined;
            const names = (level: Level) => current.levels.find((present) => present.level === level)?.name ?? null;
            return sourceText(shownSourceOf(source, current.switches), names);
        },
        // Stated at the top of the range by a level other than `user`, so removing it shows what's broader; or stated
        // by the level `at` names, which removing it takes out of.
        unsettable: (): boolean => {
            if (at?.() !== undefined) return true;
            const current = view();
            return current !== undefined && current.range.to !== 'user' && current.sources[name] === current.range.to;
        },
        range: (fallback: { min: number; max: number; step: number }) => {
            const range = view()?.ranges[name];
            return {
                min: range?.min ?? fallback.min,
                max: range?.max ?? fallback.max,
                step: range?.step ?? fallback.step,
            };
        },
        offered: (options: readonly Option[]): Option[] =>
            offeredOptions({ options }, view()?.api.backend ?? '', view()?.values[name]).map(({ option }) => option),
        links: (): Link[] => {
            const backend = view()?.api.backend ?? '';
            return (data.links ?? []).filter(
                (link) => link.backends === undefined || (backend !== '' && link.backends.includes(backend)),
            );
        },
        pick: (): PickList | undefined => live()?.picks[name],
        set: (value: unknown) => send('settings.set', { value }),
        // Saves `value` as a new option of the pick's source, which then sets it.
        create: (value: string) => send('settings.pick.create', { value }),
        unset: () => send('settings.unset', {}),
        reset: () => send('settings.reset', {}),
    };
}

export type SettingState = ReturnType<typeof useSetting>;
