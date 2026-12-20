/** @jsxImportSource @st/kit */
import { For, Note, Picker, Show, Stack } from '@st/kit';
import type { View } from '@st/kit';
import { createMemo, createSignal } from 'solid-js';
import { levelText, switchingLevelOf } from '@st/protocol/levels';
import { text } from '@st/protocol/text';
import type { Data, Text } from '@st/protocol/text';
import { useTab } from '@st/page/app';
import { offeredOn, recentFirst } from '../listing.ts';
import type { RecentKeys } from '../listing.ts';
import { VIEW } from '../protocol.ts';
import type { AnyPreset, PresetsView } from '../protocol.ts';

type PresetLevel = `preset:${string}`;

// The part of the settings view read here.
type PageView = {
    levels: { level: string; name: Data | null }[];
    places: Record<string, string[]>;
    switches: Partial<Record<PresetLevel, string>>;
    range: { from: string; to: string };
};

const levelOf = (preset: AnyPreset): PresetLevel => `preset:${preset.key}`;

/**
 * Picks which of the presets offered on the page of place `place` (`offeredOn`) is on at the top of the tab's range:
 * switching one on there switches off the others on there. Hidden if the page offers none. `recent`: the recently
 * picked presets, listed first.
 */
export function PagePresets(props: { place: string; recent: RecentKeys }): View {
    const { client } = useTab();
    const presets = client.view<PresetsView>(VIEW);
    const settings = client.view<PageView>('settings');
    const [recent, setRecent] = createSignal(props.recent.read());
    const offered = createMemo(() => offeredOn(presets()?.all ?? [], settings()?.places[props.place] ?? []));
    const top = () => settings()?.range.to ?? 'default';
    const levelName = (level: string): Text => {
        const name = settings()?.levels.find((present) => present.level === level)?.name ?? null;
        const own = levelText(level) ?? text`Level`;
        return name === null ? own : text`${own} (${name})`;
    };
    const at = (preset: AnyPreset) => switchingLevelOf(levelOf(preset), settings()?.switches ?? {});
    const onAtTop = () => offered().filter((preset) => at(preset) === top());
    const elsewhere = () =>
        offered().flatMap((preset) => {
            const level = at(preset);
            return level === null || level === top() ? [] : [{ preset, level }];
        });
    const send = async (type: string, payload: Record<string, unknown>) => {
        const result = await client.send(type, payload);
        // TODO(step 4): the page core's client types the server's refusal as a string; it is Data.
        if (!result.ok) throw text`Not switched: ${result.error as Data}`;
    };
    const choose = async (key: string) => {
        const chosen = offered().find((preset) => preset.key === key);
        if (chosen === undefined) return;
        const others = onAtTop().filter((preset) => preset.key !== key);
        if (at(chosen) !== top()) await send('settings.switch', { level: levelOf(chosen), on: true });
        for (const other of others) await send('settings.switch', { level: levelOf(other), on: false });
        setRecent(props.recent.use(key));
    };
    return (
        <Show when={offered().length > 0}>
            <Stack>
                <Show when={onAtTop().length > 0} fallback={<Note text={text`No preset on at ${levelName(top())}`} />}>
                    <For each={onAtTop()}>
                        {(preset) => <Note text={text`*${preset.name}* on at ${levelName(top())}`} />}
                    </For>
                </Show>
                <For each={elsewhere()}>
                    {(entry) => <Note text={text`${entry.preset.name} on at ${levelName(entry.level)}`} />}
                </For>
                <Show when={top() !== 'default'}>
                    <Picker
                        label={text`Switch on a preset`}
                        placeholder={text`Search presets…`}
                        options={recentFirst(recent(), offered()).map((preset) => ({
                            id: preset.key,
                            label: text`${preset.name}`,
                        }))}
                        value={null}
                        onChange={choose}
                    />
                </Show>
            </Stack>
        </Show>
    );
}
