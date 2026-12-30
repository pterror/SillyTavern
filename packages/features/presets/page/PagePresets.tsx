/** @jsxImportSource @st/kit */
import { For, Note, Picker, Show, Stack } from '@st/kit';
import type { View } from '@st/kit';
import { createMemo, createSignal } from 'solid-js';
import { applyingLevelOf, switchingLevelOf } from '@st/protocol/levels';
import { text } from '@st/protocol/text';
import type { Data } from '@st/protocol/text';
import { useTab } from '@st/page/app';
import { offeredOn } from '../listing.ts';
import type { RecentKeys } from '../listing.ts';
import { VIEW } from '../protocol.ts';
import type { AnyPreset, PresetsView } from '../protocol.ts';
import { listedByGroup } from './grouping.ts';
import { useLevelName } from './level-name.ts';
import type { LevelsView, PresetLevel } from './level-name.ts';

const levelOf = (preset: AnyPreset): PresetLevel => `preset:${preset.key}`;

/**
 * Picks which of the presets offered on the page of place `place` (`offeredOn`) is on at the top of the tab's range, or
 * at the level applying the preset there: switching one on there switches off the others on there. Hidden if the page offers none. The picker lists them by
 * group, under "Recently used" first for `recent`, the recently picked presets.
 */
export function PagePresets(props: { place: string; recent: RecentKeys }): View {
    const { client } = useTab();
    const presets = client.view<PresetsView>(VIEW);
    const settings = client.view<LevelsView>('settings');
    const [recent, setRecent] = createSignal(props.recent.read());
    const offered = createMemo(() => offeredOn(presets()?.all ?? [], settings()?.places[props.place] ?? []));
    const top = () => applyingLevelOf(settings()?.range.to ?? 'default', settings()?.switches ?? {});
    const levelName = useLevelName();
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
        if (!result.ok) throw text`Not applied: ${result.error as Data}`;
    };
    const choose = async (key: string) => {
        const chosen = offered().find((preset) => preset.key === key);
        if (chosen === undefined) return;
        const others = onAtTop().filter((preset) => preset.key !== key);
        // One on already too: choosing it again clears the values set over its own.
        await send('settings.switch', { level: levelOf(chosen), on: true });
        for (const other of others) await send('settings.switch', { level: levelOf(other), on: false });
        setRecent(props.recent.use(key));
    };
    return (
        <Show when={offered().length > 0}>
            <Stack>
                <Show when={onAtTop().length > 0} fallback={<Note text={text`No preset: ${levelName(top())}`} />}>
                    <For each={onAtTop()}>
                        {(preset) => <Note text={text`*${preset.name}*: ${levelName(top())}`} />}
                    </For>
                </Show>
                <For each={elsewhere()}>
                    {(entry) => <Note text={text`${entry.preset.name}: ${levelName(entry.level)}`} />}
                </For>
                <Show when={top() !== 'default'}>
                    <Picker
                        label={text`Apply Preset`}
                        placeholder={text`Search presets…`}
                        options={listedByGroup(recent(), offered(), '').map(({ preset, group }) => ({
                            id: preset.key,
                            label: text`${preset.name}`,
                            group,
                        }))}
                        value={null}
                        onChange={choose}
                    />
                </Show>
            </Stack>
        </Show>
    );
}
